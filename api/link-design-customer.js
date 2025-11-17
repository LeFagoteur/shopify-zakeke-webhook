// api/link-design-customer.js
// Lie design/productId au client + TAG/RENAME immédiats
// Clean: supprime 'needs-attribution' / 'zakeke-attributed'
// 1M/2M: applique le bon tag selon markings détecté

const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN_REGEX
  ? new RegExp(process.env.ALLOWED_ORIGIN_REGEX)
  : /.*/;

const SHOPIFY_ACCESS_TOKEN  = process.env.SHOPIFY_ACCESS_TOKEN;
const SHOPIFY_SHOP_DOMAIN   = process.env.SHOPIFY_SHOP_DOMAIN;
const SHOPIFY_API_VERSION   = process.env.SHOPIFY_API_VERSION || '2025-01';

function setCors(req, res) {
  const origin = req.headers.origin || '';
  if (ALLOWED_ORIGIN.test(origin)) res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS,POST');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Requested-With');
}

if (!global.designCustomerMap)  global.designCustomerMap  = new Map();
if (!global.productCustomerMap) global.productCustomerMap = new Map();

const TTL_MS = 60 * 60 * 1000;

function gcMaps() {
  const now = Date.now();
  for (const [k, v] of global.designCustomerMap.entries())  if (now - v.createdAt > TTL_MS) global.designCustomerMap.delete(k);
  for (const [k, v] of global.productCustomerMap.entries()) if (now - v.createdAt > TTL_MS) global.productCustomerMap.delete(k);
}

// ✅ Nouvelle logique de validation
const isValidPro = t => {
  if (!t) return false;
  const normalized = t.toLowerCase().trim();
  
  // Doit commencer par "pro"
  if (!normalized.startsWith('pro')) return false;
  
  // Doit avoir plus de 3 caractères
  if (normalized.length <= 3) return false;
  
  // Exclut les tags qui contiennent "membre" (couvre membre-pro, membre-premium, membre-gratuit)
  if (normalized.includes('membre')) return false;
  
  return true;
};

async function shopifyGraphQL(query, variables = {}) {
  const r = await fetch(`https://${SHOPIFY_SHOP_DOMAIN}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, {
    method: 'POST',
    headers: {
      'X-Shopify-Access-Token': SHOPIFY_ACCESS_TOKEN,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ query, variables })
  });
  const data = await r.json();
  if (data.errors) throw new Error(JSON.stringify(data.errors));
  return data.data;
}

function companyFromProTag(tag) {
  const raw = String(tag || '').replace(/^pro[-_]?/i, '');
  return raw.replace(/[-_]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim();
}
function capitalizeFirst(str) { return str ? str.charAt(0).toUpperCase() + str.slice(1) : ''; }
function escapeRe(s) { return String(s).replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&'); }

async function getProduct(gid) {
  const q = `query($id: ID!){ product(id:$id){ id title tags } }`;
  const d = await shopifyGraphQL(q, { id: gid });
  return d.product;
}

// ============================================================
// FONCTION PRINCIPALE : Appliquer les tags selon la logique
// ============================================================
function applyTagsLogic(existingTags, baseMmTags, markings) {
  console.log('[applyTagsLogic] Input:', { existingTags, baseMmTags, markings });
  
  // Si pas de baseMmTags, on garde les tags existants tels quels
  if (!Array.isArray(baseMmTags) || baseMmTags.length === 0) {
    console.log('[applyTagsLogic] Pas de baseMmTags → on garde les tags existants');
    return Array.from(new Set(existingTags));
  }

  // Si pas de markings défini, on garde les tags existants
  if (markings !== 1 && markings !== 2) {
    console.log('[applyTagsLogic] Markings non défini → on garde les tags existants');
    return Array.from(new Set(existingTags));
  }

  // Séparer les tags existants : MM vs autres
  const existingMmTags = existingTags.filter(t => /-[12]M$/i.test(t));
  const existingOtherTags = existingTags.filter(t => !/-[12]M$/i.test(t));

  // Séparer les baseMmTags : MM vs autres
  const baseMmTagsWithSuffix = baseMmTags.filter(t => /-[12]M$/i.test(t));
  const baseMmTagsWithoutSuffix = baseMmTags.filter(t => !/-[12]M$/i.test(t));

  console.log('[applyTagsLogic] Analyse:', {
    existingMmTags,
    existingOtherTags,
    baseMmTagsWithSuffix,
    baseMmTagsWithoutSuffix
  });

  // ============================================================
  // CAS 1 : baseMmTags contient des tags -1M/-2M
  // → Produit avec 2 côtés personnalisables
  // ============================================================
  if (baseMmTagsWithSuffix.length > 0) {
    console.log('[applyTagsLogic] CAS 1 : Produit avec tags -1M/-2M');
    
    // Extraire les préfixes uniques (ex: "TS-CB-H-IN" de "TS-CB-H-IN-1M")
    const prefixes = new Set();
    baseMmTagsWithSuffix.forEach(tag => {
      const match = tag.match(/^(.+?)-[12]M$/i);
      if (match) prefixes.add(match[1]);
    });

    console.log('[applyTagsLogic] Préfixes détectés:', Array.from(prefixes));

    // Pour chaque préfixe, on applique le bon suffixe selon markings
    const suffix = markings === 2 ? '2M' : '1M';
    const tagsToApply = Array.from(prefixes).map(prefix => `${prefix}-${suffix}`);

    console.log('[applyTagsLogic] Tags à appliquer:', tagsToApply);

    // IMPORTANT : On supprime TOUS les tags MM existants d'abord
    const cleanedOtherTags = existingTags.filter(t => !/-[12]M$/i.test(t));
    
    // Résultat final : autres tags (sans MM) + nouveaux tags MM
    const result = Array.from(new Set([...cleanedOtherTags, ...tagsToApply]));
    console.log('[applyTagsLogic] Résultat final:', result);
    return result;
  }

  // ============================================================
  // CAS 2 : baseMmTags ne contient QUE des tags sans -1M/-2M
  // → Produit avec 1 seul côté (mugs, chaussettes)
  // ============================================================
  if (baseMmTagsWithoutSuffix.length > 0) {
    console.log('[applyTagsLogic] CAS 2 : Produit avec tag unique (ex: MUGS)');
    
    // On supprime tous les tags MM existants et on garde le tag de base
    const result = Array.from(new Set([...existingOtherTags, ...baseMmTagsWithoutSuffix]));
    console.log('[applyTagsLogic] Résultat final:', result);
    return result;
  }

  // ============================================================
  // CAS 3 : Fallback - on garde tel quel
  // ============================================================
  console.log('[applyTagsLogic] CAS 3 : Fallback - garde tel quel');
  return Array.from(new Set(existingTags));
}

// options: { rename, markings, baseMmTags[], retries, waitMs }
async function tagProductNow(productIdNum, customerTag, options = {}) {
  const { rename = true, markings = null, baseMmTags = [], retries = 6, waitMs = 1500 } = options;
  const gid = `gid://shopify/Product/${productIdNum}`;

  console.log('[tagProductNow] Début avec:', { productIdNum, customerTag, markings, baseMmTags });

  for (let i = 1; i <= retries; i++) {
    try {
      const pd = await getProduct(gid);
      if (!pd) throw new Error('Produit introuvable');

      console.log('[tagProductNow] Produit actuel:', { title: pd.title, tags: pd.tags });

      const existing = Array.isArray(pd.tags) ? pd.tags : [];
      
      // 1) Nettoyage: supprimer ces tags temporaires
      let next = existing.filter(t => t !== 'needs-attribution' && t !== 'zakeke-attributed');

      // 2) Tag pro
      if (customerTag && !next.includes(customerTag)) {
        next.push(customerTag);
      }

      // 3) Application de la logique des tags MM
      const mkNorm = (markings === 1 || markings === 2) ? markings : null;
      
      if (mkNorm !== null && Array.isArray(baseMmTags) && baseMmTags.length > 0) {
        console.log('[tagProductNow] Application de la logique avec:', { mkNorm, baseMmTags });
        next = applyTagsLogic(next, baseMmTags, mkNorm);
      } else {
        console.log('[tagProductNow] Pas de logique MM à appliquer');
      }

      const nextTags = Array.from(new Set(next));
      console.log('[tagProductNow] Tags finaux:', nextTags);

      // 4) Titre "Client - Produit" + " - 2 marquages" si besoin
      let nextTitle = pd.title;
      if (rename && customerTag) {
        const comp = capitalizeFirst(companyFromProTag(customerTag));
        if (comp) {
          const suffixRe = new RegExp(`\\s*-\\s*${escapeRe(comp)}$`, 'i');
          let baseTitle = nextTitle.replace(suffixRe, '').trim();
          const prefixRe = new RegExp(`^${escapeRe(comp)}\\s*-\\s*`, 'i');
          nextTitle = prefixRe.test(baseTitle) ? baseTitle : `${comp} - ${baseTitle}`;
        }
      }
      
      const twoSuffix = ' - 2 marquages';
      if (mkNorm === 2) {
        if (!nextTitle.endsWith(twoSuffix)) nextTitle += twoSuffix;
      } else if (nextTitle.endsWith(twoSuffix)) {
        nextTitle = nextTitle.slice(0, -twoSuffix.length);
      }

      // 5) Idempotence
      const sameTags = (existing.length === nextTags.length) && existing.every(t => nextTags.includes(t));
      const nothing = sameTags && nextTitle === pd.title;
      if (nothing) {
        console.log('[tagProductNow] Rien à faire (idempotent)');
        return { ok: true, reason: 'nothing-to-do', title: pd.title, tags: nextTags };
      }

      // 6) Mutation
      console.log('[tagProductNow] Mutation vers:', { title: nextTitle, tags: nextTags });
      const m = `mutation($input: ProductInput!){
        productUpdate(input:$input){
          product{ id title tags }
          userErrors{ field message }
        }
      }`;
      const res = await shopifyGraphQL(m, { input: { id: gid, tags: nextTags, title: nextTitle } });
      const ue = res.productUpdate?.userErrors || [];
      if (ue.length) throw new Error('productUpdate errors: ' + JSON.stringify(ue));
      
      console.log('[tagProductNow] Succès!');
      return { ok: true, title: nextTitle, tags: nextTags };
    } catch (e) {
      console.error(`[tagProductNow] Tentative ${i}/${retries} échouée:`, e.message);
      if (i === retries) return { ok: false, error: e.message };
      await new Promise(r => setTimeout(r, waitMs));
    }
  }
}

function parseBody(body) {
  if (!body) return {};
  if (typeof body === 'string') { try { return JSON.parse(body); } catch { return {}; } }
  return body;
}

module.exports = async function handler(req, res) {
  setCors(req, res);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST' && req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  try {
    if (req.method === 'GET') {
      const pid = req.query?.productId ? String(req.query.productId) : null;
      const did = req.query?.designId || null;
      return res.status(200).json({
        byProduct: pid ? global.productCustomerMap.get(pid) || null : null,
        byDesign:  did ? global.designCustomerMap.get(did)  || null : null,
        sizes: { product: global.productCustomerMap.size || 0, design: global.designCustomerMap.size || 0 }
      });
    }

    const { designId, customerId, customerEmail, customerTag, productId, markings, baseMmTags, seedSource } = parseBody(req.body);
    console.log('[link-design-customer] <- payload', { productId, markings, seedSource, baseMmTags });
    if (!customerId || !customerEmail) return res.status(400).json({ error: 'Missing customerId or customerEmail' });
    if (!isValidPro(customerTag))  return res.status(200).json({ success: false, reason: 'not-pro' });
    if (!designId && !productId)   return res.status(400).json({ error: 'Missing designId or productId' });

    const attrib = { customerId, customerEmail, customerTag, productId: productId || null, createdAt: Date.now(), from: 'link-design-customer' };
    if (designId) global.designCustomerMap.set(designId, attrib);
    if (productId) global.productCustomerMap.set(String(productId), attrib);
    gcMaps();

    let tagging = null;
    if (productId) {
      const mk = Number(markings);
      const mkNorm = (mk === 1 || mk === 2) ? mk : null;
      const seed = Array.isArray(baseMmTags) ? baseMmTags : [];
      tagging = await tagProductNow(productId, customerTag, { rename: true, markings: mkNorm, baseMmTags: seed, retries: 6, waitMs: 1500 });
    }

    return res.status(200).json({
      success: true,
      designId: designId || null,
      productId: productId || null,
      customerId,
      customerTag,
      markings: (Number(markings) === 1 || Number(markings) === 2) ? Number(markings) : null,
      tagging
    });
  } catch (err) {
    console.error('[link-design-customer] error', err);
    return res.status(500).json({ error: 'Internal server error', message: err.message });
  }
};
