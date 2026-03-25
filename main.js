const GQL_URL = 'https://arweave.net/graphql';
const ID_RE = /^[A-Za-z0-9_-]{43}$/;
const DEFAULT_ROOT_ID = 'bSpWJvwsHtzoFuJY8u8gCbTZVaLhhcq8lZnjwGwv0LQ';
const LOADING_MESSAGES = [
  'Analyzing lineage...',
  'Unmangling GraphQL response...',
  'Climbing the tree...',
  'Sequencing fork DNA...'
];
const SPINNER = ['|', '/', '-', '\\'];

const ui = {
  rootId: document.getElementById('root-id'),
  loadBtn: document.getElementById('load-btn'),
  stats: document.getElementById('stats'),
  overlay: document.getElementById('loading-overlay'),
  graph3d: document.getElementById('graph-3d'),
  sidePanel: document.getElementById('side-panel'),
  panelContent: document.getElementById('panel-content'),
  panelClose: document.getElementById('panel-close')
};

const titleCache = new Map();
const titleInflight = new Map();

/** @type {any} */
let graphInstance = null;
let orbitLoopId = null;
/** @type {{ material: any; phase: number }[]} */
const trendingPulseMaterials = [];

/** @type {LineageContext | null} */
let lineageContext = null;

/**
 * @typedef {Object} LineageContext
 * @property {string} rootId
 * @property {Map<string, number>} forkCount
 * @property {Map<string, number>} depth
 * @property {Set<string>} trendingIds
 * @property {Set<string>} trendingForkIds
 * @property {Set<string>} recentIds
 * @property {string[]} topForkIds
 */

function esc(value) {
  return String(value || '').replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
}

function short(id) {
  return `${id.slice(0, 6)}...${id.slice(-4)}`;
}

function trimLabel(value, max = 34) {
  if (!value) return '(untitled)';
  const oneLine = value.replace(/\s+/g, ' ').trim();
  if (!oneLine) return '(untitled)';
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
}

async function fetchPageTitle(id) {
  if (titleCache.has(id)) return titleCache.get(id);
  if (titleInflight.has(id)) return titleInflight.get(id);

  const request = (async () => {
    try {
      const response = await fetch(`https://arweave.net/${encodeURIComponent(id)}/`);
      const html = await response.text();
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const title = doc.querySelector('title')?.textContent?.trim() || doc.querySelector('h1')?.textContent?.trim() || '';
      const normalized = trimLabel(title, 90);
      titleCache.set(id, normalized);
      return normalized;
    } catch {
      titleCache.set(id, '(untitled)');
      return '(untitled)';
    } finally {
      titleInflight.delete(id);
    }
  })();

  titleInflight.set(id, request);
  return request;
}

async function gql(query, variables) {
  const res = await fetch(GQL_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables })
  });
  const data = await res.json();
  if (!res.ok || data.errors?.length) {
    throw new Error(data.errors?.[0]?.message || `GraphQL error ${res.status}`);
  }
  return data.data;
}

/**
 * @param {string} id
 * @returns {Promise<{ tags: Record<string, string>, owner: string, timestamp: number }>}
 */
async function fetchNodeTags(id) {
  const query = `
    query ($id: String!) {
      transactions(ids: [$id], first: 1) {
        edges {
          node {
            id
            owner { address }
            block { timestamp }
            tags { name value }
          }
        }
      }
    }
  `;
  try {
    const data = await gql(query, { id });
    const edge = data?.transactions?.edges?.[0]?.node;
    if (!edge) {
      return { tags: {}, owner: '', timestamp: 0 };
    }
    const tags = {};
    for (const t of edge.tags || []) {
      if (t?.name && t?.value !== undefined) tags[t.name] = String(t.value);
    }
    return {
      tags,
      owner: edge.owner?.address || '',
      timestamp: Number(edge.block?.timestamp) || 0
    };
  } catch {
    return { tags: {}, owner: '', timestamp: 0 };
  }
}

async function fetchChildren(parent) {
  const query = `
    query ($parent: String!) {
      transactions(
        first: 100
        sort: HEIGHT_DESC
        tags: [
          { name: "forked-from", values: [$parent] }
          { name: "Type", values: ["manifest"] }
        ]
      ) {
        edges {
          node {
            id
            owner { address }
            block { timestamp }
          }
        }
      }
    }
  `;
  const data = await gql(query, { parent });
  return data.transactions.edges.map((edge) => edge.node);
}

/**
 * @param {Record<string, string>} parent
 * @param {Record<string, string>} child
 */
function generateChangeSummary(parent, child) {
  const pKeys = new Set(Object.keys(parent));
  const cKeys = new Set(Object.keys(child));
  const added = [...cKeys].filter((k) => !pKeys.has(k));
  const removed = [...pKeys].filter((k) => !cKeys.has(k));
  const changed = [];
  for (const k of [...cKeys].filter((k) => pKeys.has(k))) {
    if (parent[k] !== child[k]) changed.push({ name: k, from: parent[k], to: child[k] });
  }

  const parts = [];
  if (added.length) parts.push(`added tags: ${added.join(', ')}`);
  if (removed.length) parts.push(`removed tags: ${removed.join(', ')}`);
  for (const ch of changed) {
    parts.push(`changed ${ch.name}: "${ch.from}" → "${ch.to}"`);
  }
  if (!parts.length) parts.push('No tag differences detected vs parent (same keys and values).');

  return { lines: parts, added, removed, changed };
}

function formatRelativeTime(tsSec) {
  if (!tsSec) return 'unknown time';
  const d = Date.now() - tsSec * 1000;
  const days = Math.floor(d / (24 * 3600 * 1000));
  if (days < 1) return 'today';
  if (days === 1) return '1 day ago';
  if (days < 30) return `${days} days ago`;
  const months = Math.floor(days / 30);
  return months === 1 ? 'about 1 month ago' : `about ${months} months ago`;
}

/**
 * @param {any} node
 * @param {LineageContext} ctx
 * @param {{ parentTags: Record<string, string>, childTags: Record<string, string>, newTagCount: number }} tagInfo
 */
function computeSignificance(node, ctx, tagInfo) {
  const forks = ctx.forkCount.get(node.id) || 0;
  const depth = ctx.depth.get(node.id) ?? 0;
  const maxFork = Math.max(1, ...[...ctx.forkCount.values()]);
  const lines = [];

  if (forks > 0) {
    const rank = forks >= maxFork * 0.8 && forks >= 2;
    lines.push(
      rank
        ? `This manifest has been forked ${forks} time(s)—among the most active branches in this lineage.`
        : `This manifest has ${forks} direct fork(s).`
    );
  } else {
    lines.push('No downstream forks yet—this is a leaf in the current graph.');
  }

  lines.push(
    `Lineage depth: ${depth === 0 ? 'root' : `${depth} hop(s)`} from the root manifest.`
  );

  lines.push(`Deployed ${formatRelativeTime(node.timestamp)}.`);

  if (tagInfo.newTagCount > 0) {
    lines.push(`Innovation: ${tagInfo.newTagCount} tag key(s) differ from the parent (new or changed).`);
  } else if (node.parent) {
    lines.push('Tag set matches the parent structure—mostly a redeploy or metadata tweak.');
  }

  return lines;
}

/**
 * @param {any} node
 * @param {LineageContext} ctx
 */
function suggestImprovements(node, ctx) {
  const forks = ctx.forkCount.get(node.id) || 0;
  const depth = ctx.depth.get(node.id) ?? 0;
  const parentChildCount = node.parent ? ctx.forkCount.get(node.parent) || 0 : 0;
  const siblingCount = Math.max(0, parentChildCount - 1);
  const suggestions = [];

  if (forks === 0) {
    suggestions.push('Add distinctive App-Version bumps and a clear Code-Archive tag so forks are easier to trace.');
  }
  if (forks < 2 && depth > 0) {
    suggestions.push('Consider publishing a manifest with richer tags (App-Name, features) to attract more forks.');
  }
  if (siblingCount > 3) {
    suggestions.push('Many siblings share this parent—highlight unique capabilities in tags to stand out.');
  }
  if (ctx.trendingForkIds.has(node.id)) {
    suggestions.push('You are on a hot branch—document breaking changes in App-Version for downstream devs.');
  }
  if (suggestions.length < 2) {
    suggestions.push('Add a small README or landing page in the manifest so the graph title shows your intent.');
  }
  if (suggestions.length < 3) {
    suggestions.push('Keep forked-from pointing at the exact parent manifest you extended.');
  }
  return suggestions.slice(0, 3);
}

/**
 * @param {string} rootId
 * @returns {Promise<{ edges: any[], context: LineageContext }>}
 */
async function loadLineage(rootId) {
  const visited = new Set([rootId]);
  const queue = [rootId];
  const edges = [];
  const forkCount = new Map();

  while (queue.length) {
    const parent = queue.shift();
    const children = await fetchChildren(parent);
    for (const child of children) {
      forkCount.set(parent, (forkCount.get(parent) || 0) + 1);
      if (!visited.has(child.id)) {
        visited.add(child.id);
        queue.push(child.id);
      }
      edges.push({
        id: child.id,
        parent,
        owner: child.owner?.address || '',
        timestamp: child.block?.timestamp || 0
      });
    }
  }

  for (const id of visited) {
    if (!forkCount.has(id)) forkCount.set(id, 0);
  }

  const depth = new Map();
  depth.set(rootId, 0);
  for (const e of edges) {
    depth.set(e.id, (depth.get(e.parent) ?? 0) + 1);
  }

  const sortedByForks = [...forkCount.entries()].filter(([, c]) => c > 0).sort((a, b) => b[1] - a[1]);
  const topForkIds = [...new Set(sortedByForks.slice(0, 3).map(([id]) => id))];

  const rootMeta = await fetchNodeTags(rootId);
  const rootTs = rootMeta.timestamp || 0;
  const allTs = [rootTs, ...edges.map((e) => e.timestamp)].filter((t) => t > 0);
  const sortedTs = [...allTs].sort((a, b) => a - b);
  let cutoff = 0;
  if (sortedTs.length) {
    const cutoffIdx = Math.floor((sortedTs.length - 1) * 0.75);
    cutoff = sortedTs[cutoffIdx];
  }

  const recentIds = new Set();
  if (sortedTs.length && rootTs >= cutoff) recentIds.add(rootId);
  for (const e of edges) {
    if (sortedTs.length && e.timestamp >= cutoff) recentIds.add(e.id);
  }

  const trendingForkIds = new Set(topForkIds);
  const trendingIds = new Set([...trendingForkIds, ...recentIds]);

  const context = {
    rootId,
    forkCount,
    depth,
    trendingIds,
    trendingForkIds,
    recentIds,
    topForkIds
  };

  return { edges, context };
}

function playBootSequence() {
  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(150, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(600, ctx.currentTime + 1.5);
    gain.gain.setValueAtTime(0, ctx.currentTime);
    gain.gain.linearRampToValueAtTime(0.3, ctx.currentTime + 0.2);
    gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 1.5);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 1.5);
  } catch (err) {
    console.warn('Audio sequence blocked or unsupported:', err);
  }
}

function startLoadingOverlay() {
  ui.overlay.style.display = 'flex';
  ui.overlay.innerHTML = `
    <div class="diagram-loading" role="status" aria-live="polite">
      <div class="cli-loading" id="cli-loading"></div>
    </div>
  `;

  const target = document.getElementById('cli-loading');
  let messageIdx = 0;
  let spinnerIdx = 0;

  const draw = () => {
    target.textContent = `[${SPINNER[spinnerIdx]}] ${LOADING_MESSAGES[messageIdx]}`;
  };

  draw();
  const spinnerTimer = setInterval(() => {
    spinnerIdx = (spinnerIdx + 1) % SPINNER.length;
    draw();
  }, 130);

  const messageTimer = setInterval(() => {
    messageIdx = (messageIdx + 1) % LOADING_MESSAGES.length;
    draw();
  }, 4200);

  return () => {
    clearInterval(spinnerTimer);
    clearInterval(messageTimer);
    ui.overlay.style.display = 'none';
  };
}

function renderFrameMessage(message, error = false) {
  ui.overlay.style.display = 'flex';
  ui.overlay.innerHTML = `
    <div class="diagram-loading ${error ? 'error' : ''}" style="cursor:pointer" onclick="document.getElementById('loading-overlay').style.display='none'">
      <div class="cli-loading">${esc(message)}</div>
      ${error ? '<div style="margin-top:20px; font-size: 0.8rem; opacity: 0.7">[Click anywhere to dismiss]</div>' : ''}
    </div>
  `;
  if (!error) {
    ui.overlay.onclick = null;
  } else {
    ui.overlay.onclick = () => (ui.overlay.style.display = 'none');
  }
}

function closeSidePanel() {
  ui.sidePanel.classList.remove('open');
  ui.sidePanel.setAttribute('aria-hidden', 'true');
}

function openSidePanel() {
  ui.sidePanel.classList.add('open');
  ui.sidePanel.setAttribute('aria-hidden', 'false');
}

/**
 * @param {any} node
 * @param {LineageContext} ctx
 */
async function renderNodePanel(node, ctx) {
  openSidePanel();
  ui.panelContent.innerHTML = '<div class="panel-loading">Loading insights…</div>';

  const parentId = node.parent || null;
  const [childMeta, parentMeta] = await Promise.all([
    fetchNodeTags(node.id),
    parentId ? fetchNodeTags(parentId) : Promise.resolve({ tags: {}, owner: '', timestamp: 0 })
  ]);

  const childTags = childMeta.tags;
  const parentTags = parentMeta.tags;
  const diff = parentId ? generateChangeSummary(parentTags, childTags) : { lines: ['This is the root manifest—no parent to compare.'], added: [], removed: [], changed: [] };

  const newTagCount = parentId ? diff.added.length + diff.changed.length : 0;

  const sigLines = computeSignificance(node, ctx, {
    parentTags,
    childTags,
    newTagCount
  });

  const suggestions = suggestImprovements(node, ctx);
  const sameOwner = parentId && node.owner && parentMeta.owner && node.owner === parentMeta.owner;

  const title = titleCache.get(node.id) || short(node.id);
  await fetchPageTitle(node.id);
  const hydratedTitle = titleCache.get(node.id) || title;

  let whatHtml = '';
  if (parentId) {
    whatHtml = `
      <div class="panel-section">
        <h3 class="panel-h">What changed</h3>
        <ul class="panel-list">${diff.lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>
        <p class="panel-meta"><strong>Owner:</strong> ${sameOwner ? 'Same as parent' : 'Different from parent'}</p>
        <p class="panel-meta"><strong>Parent:</strong> <code>${esc(short(parentId))}</code></p>
      </div>`;
  } else {
    whatHtml = `<div class="panel-section"><h3 class="panel-h">What changed</h3><p>${esc(diff.lines[0])}</p></div>`;
  }

  const sigHtml = `
    <div class="panel-section">
      <h3 class="panel-h">Why this fork matters</h3>
      <ul class="panel-list">${sigLines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>
    </div>`;

  const sugHtml = `
    <div class="panel-section">
      <h3 class="panel-h">Suggest improvements</h3>
      <ul class="panel-list panel-suggestions">${suggestions.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>
    </div>`;

  ui.panelContent.innerHTML = `
    <div class="panel-header">
      <h2 class="panel-title">${esc(hydratedTitle)}</h2>
      <p class="panel-tx"><code>${esc(node.id)}</code></p>
      <a class="panel-open-link" href="https://arweave.net/${encodeURIComponent(node.id)}/" target="_blank" rel="noopener">Open app on Arweave</a>
    </div>
    ${whatHtml}
    ${sigHtml}
    ${sugHtml}
  `;
}

function render3DGraph(rootId, descendants, ctx) {
  lineageContext = ctx;
  trendingPulseMaterials.length = 0;

  const nodes = [];
  const links = [];
  const nodeMap = new Set();

  for (const node of descendants) {
    if (!nodeMap.has(node.id)) {
      nodeMap.add(node.id);
      const isRoot = node.id === rootId;
      const isTrending = ctx.trendingIds.has(node.id);
      const fc = ctx.forkCount.get(node.id) || 0;
      const depth = ctx.depth.get(node.id) ?? 0;
      nodes.push({
        id: node.id,
        parent: node.parent,
        owner: node.owner,
        timestamp: node.timestamp,
        isRoot,
        isTrending,
        forkCount: fc,
        depth
      });
      fetchPageTitle(node.id);
    }
    if (node.parent) {
      links.push({ source: node.parent, target: node.id });
    }
  }

  if (!nodeMap.has(rootId)) {
    nodes.push({
      id: rootId,
      parent: null,
      owner: '',
      timestamp: 0,
      isRoot: true,
      isTrending: ctx.trendingIds.has(rootId),
      forkCount: ctx.forkCount.get(rootId) || 0,
      depth: 0
    });
    fetchPageTitle(rootId);
  }

  const THREE = window.THREE;

  const sphereSize = (n) => {
    if (n.isRoot) return 7;
    if (n.isTrending) return 10;
    return 6;
  };

  const sphereColor = (n) => {
    if (n.isRoot) return '#ff5500';
    if (n.isTrending) return '#ff8800';
    return '#00ffff';
  };

  if (!graphInstance) {
    graphInstance = ForceGraph3D()(ui.graph3d)
      .backgroundColor('#050a0e')
      .nodeRelSize(6)
      .nodeThreeObject((node) => {
        const color = sphereColor(node);
        const r = sphereSize(node);
        const material = new THREE.MeshStandardMaterial({
          color,
          emissive: color,
          emissiveIntensity: node.isTrending ? 0.95 : 0.8,
          transparent: true,
          opacity: 0.92
        });
        const mesh = new THREE.Mesh(new THREE.SphereGeometry(r, 20, 20), material);
        if (node.isTrending) {
          trendingPulseMaterials.push({ material, phase: Math.random() * Math.PI * 2 });
        }
        return mesh;
      })
      .nodeLabel((node) => {
        const title = titleCache.get(node.id) || short(node.id);
        const ts = node.timestamp ? new Date(node.timestamp * 1000).toLocaleString() : 'root';
        const fc = node.forkCount ?? 0;
        const d = node.depth ?? 0;
        const trend = node.isTrending ? ' · Hot' : '';
        return `
           <div class="hud-tooltip">
             <div class="hud-title">${esc(title)}</div>
             <div class="hud-sub">TX: ${short(node.id)}</div>
             <div class="hud-sub">Depth: ${d} · Direct forks: ${fc}${trend}</div>
             <div class="hud-sub">Time: ${ts}</div>
           </div>
         `;
      })
      .linkDirectionalParticles(2)
      .linkDirectionalParticleSpeed(0.005)
      .linkDirectionalParticleWidth(2.5)
      .linkWidth(1)
      .linkColor(() => 'rgba(0, 255, 255, 0.3)')
      .onNodeClick((node) => {
        if (lineageContext) renderNodePanel(node, lineageContext);
      });

    const ambientLight = new THREE.AmbientLight(0xffffff, 0.5);
    graphInstance.scene().add(ambientLight);

    let angle = 0;
    const distance = 800;
    const loop = () => {
      angle += 0.001;
      const cam = graphInstance.camera();
      if (cam && ui.graph3d && !ui.graph3d.matches(':hover')) {
        graphInstance.cameraPosition(
          {
            x: distance * Math.sin(angle),
            z: distance * Math.cos(angle)
          },
          null,
          0
        );
      }
      const t = performance.now() / 1000;
      for (const entry of trendingPulseMaterials) {
        entry.material.emissiveIntensity = 0.65 + 0.35 * Math.sin(t * 2.8 + entry.phase);
      }
      orbitLoopId = requestAnimationFrame(loop);
    };
    orbitLoopId = requestAnimationFrame(loop);
  } else {
    graphInstance
      .nodeThreeObject((node) => {
        const color = sphereColor(node);
        const r = sphereSize(node);
        const material = new THREE.MeshStandardMaterial({
          color,
          emissive: color,
          emissiveIntensity: node.isTrending ? 0.95 : 0.8,
          transparent: true,
          opacity: 0.92
        });
        if (node.isTrending) {
          trendingPulseMaterials.push({ material, phase: Math.random() * Math.PI * 2 });
        }
        return new THREE.Mesh(new THREE.SphereGeometry(r, 20, 20), material);
      })
      .nodeLabel((node) => {
        const title = titleCache.get(node.id) || short(node.id);
        const ts = node.timestamp ? new Date(node.timestamp * 1000).toLocaleString() : 'root';
        const fc = node.forkCount ?? 0;
        const d = node.depth ?? 0;
        const trend = node.isTrending ? ' · Hot' : '';
        return `
           <div class="hud-tooltip">
             <div class="hud-title">${esc(title)}</div>
             <div class="hud-sub">TX: ${short(node.id)}</div>
             <div class="hud-sub">Depth: ${d} · Direct forks: ${fc}${trend}</div>
             <div class="hud-sub">Time: ${ts}</div>
           </div>
         `;
      })
      .onNodeClick((node) => {
        if (lineageContext) renderNodePanel(node, lineageContext);
      });
  }

  graphInstance.graphData({ nodes, links });
  playBootSequence();
}

ui.rootId.value = DEFAULT_ROOT_ID;

ui.panelClose.addEventListener('click', closeSidePanel);

if (ui.sidePanel) {
  ui.sidePanel.addEventListener('click', (e) => {
    if (e.target === ui.sidePanel) closeSidePanel();
  });
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeSidePanel();
});

ui.loadBtn.addEventListener('click', async () => {
  const rootId = ui.rootId.value.trim();
  if (!ID_RE.test(rootId)) {
    renderFrameMessage('[!] Invalid root transaction ID.', true);
    return;
  }

  try {
    new window.AudioContext().resume();
  } catch (e) {
    /* ignore */
  }

  ui.loadBtn.disabled = true;
  const stopLoading = startLoadingOverlay();

  try {
    const { edges, context } = await loadLineage(rootId);
    ui.stats.textContent = `Nodes: ${edges.length}`;
    stopLoading();
    render3DGraph(rootId, edges, context);
  } catch (error) {
    stopLoading();
    const message = error.message || String(error);
    renderFrameMessage(`[!] ${message}`, true);
  } finally {
    ui.loadBtn.disabled = false;
  }
});
