// ─── Figma Ad Modifier — Plugin Main Thread ───────────────────────────────────

figma.showUI(__html__, { width: 400, height: 680 });

// Send saved API key to UI as soon as it loads
figma.clientStorage.getAsync("claude_api_key").then(function(key) {
  if (key) figma.ui.postMessage({ type: "load-key", key: key });
});

// ── Helpers ──────────────────────────────────────────────────────────────────

function safeVal(v) {
  try { return v === figma.mixed ? null : v; } catch (_) { return null; }
}

// Parse **bold** markdown → { text, boldRanges: [{start, end}] }
function parseBold(str) {
  const boldRanges = [];
  let plain = "";
  let i = 0;
  while (i < str.length) {
    if (str[i] === "*" && str[i + 1] === "*") {
      const close = str.indexOf("**", i + 2);
      if (close !== -1) {
        const start = plain.length;
        plain += str.slice(i + 2, close);
        boldRanges.push({ start, end: plain.length });
        i = close + 2;
      } else {
        plain += str[i++];
      }
    } else {
      plain += str[i++];
    }
  }
  return { text: plain, boldRanges };
}

// Get the font family from a text node (falls back to Inter)
function getFontFamily(textNode) {
  const fn = safeVal(textNode.fontName);
  if (fn) return fn.family;
  try {
    const range = textNode.getRangeFontName(0, 1);
    if (range && range !== figma.mixed) return range.family;
  } catch (_) {}
  return "Inter";
}

// Load every font variant used inside a text node (handles mixed font styles)
async function loadAllFonts(textNode) {
  const seen = new Set();

  async function tryLoad(fn) {
    if (!fn || fn === figma.mixed) return;
    const key = fn.family + "::" + fn.style;
    if (seen.has(key)) return;
    seen.add(key);
    try { await figma.loadFontAsync(fn); } catch (_) {}
  }

  // Scan every character for font overrides
  const len = textNode.characters.length;
  for (let i = 0; i < len; i++) {
    try {
      const fn = textNode.getRangeFontName(i, i + 1);
      await tryLoad(fn);
    } catch (_) {}
  }

  // Also load the node-level default font
  await tryLoad(safeVal(textNode.fontName));

  // Guarantee at least one font is loaded
  if (!seen.size) {
    await figma.loadFontAsync({ family: "Inter", style: "Regular" });
  }
}

// Depth-first traversal — returns every node in the tree in DFS order
function dfsNodes(root) {
  const result = [];
  function walk(n) {
    result.push(n);
    if ("children" in n) n.children.forEach(walk);
  }
  walk(root);
  return result;
}

// Extract a serialisable summary of the tree for the UI
function extractTree(node, path) {
  const currentPath = path ? path + "/" + node.name : node.name;
  const out = { id: node.id, name: node.name, type: node.type, path: currentPath };

  if (node.type === "TEXT") {
    out.characters = node.characters || "";
    out.fontSize   = safeVal(node.fontSize) || 16;
    const fn       = safeVal(node.fontName);
    out.fontFamily = fn ? fn.family : "Inter";
    out.fontStyle  = fn ? fn.style  : "Regular";
    out.x          = node.x;
    out.y          = node.y;
    out.width      = node.width;
    out.height     = node.height;
  }

  if ("children" in node) {
    out.children = node.children.map((c) => extractTree(c, currentPath));
  }
  return out;
}

// ── Text fitting constants ────────────────────────────────────────────────────
// Font will shrink down to MIN_FONT_SIZE. Below that we shorten the copy instead.
const MIN_FONT_SIZE = 11; // px — anything smaller is unreadable on a static ad

// ── Apply bold ranges helper (re-used in both phases) ────────────────────────
function applyBoldRanges(target, boldRanges, family, maxLen) {
  for (const { start, end } of boldRanges) {
    if (start >= maxLen) continue;           // range fell off the end after shortening
    const clampedEnd = Math.min(end, maxLen);
    try {
      target.setRangeFontName(start, clampedEnd, { family, style: "Bold" });
    } catch (_) {
      try { target.setRangeFontName(start, clampedEnd, { family: "Inter", style: "Bold" }); } catch (_) {}
    }
  }
}

// ── Measure content height with auto-resize, then restore ────────────────────
function measureHeight(target, origWidth, origHeight) {
  target.textAutoResize = "HEIGHT";
  const h = target.height;
  target.textAutoResize = "NONE";
  target.resize(origWidth, origHeight);
  return h;
}

// ── Main fit function ─────────────────────────────────────────────────────────
// Phase 1 — shrink font size down to MIN_FONT_SIZE.
// Phase 2 — if still overflowing, returns overflow metadata so the UI can ask
//            Claude to rewrite the copy more concisely.
// Returns null if text fits, or an overflow descriptor object if it doesn't.
async function setTextWithFit(target, plainText, boldRanges, family) {
  const origHeight   = target.height;
  const origWidth    = target.width;
  const origResize   = target.textAutoResize;
  const origFontSize = safeVal(target.fontSize);

  // Set text + bold
  target.characters = plainText;
  applyBoldRanges(target, boldRanges, family, plainText.length);

  // Only enforce fit on fixed-size boxes with uniform font size
  if (origResize !== "NONE" || !origFontSize) return null;

  // ── Phase 1: shrink font size down to MIN_FONT_SIZE ───────────────────────
  target.textAutoResize = "HEIGHT";

  if (target.height > origHeight) {
    let size = origFontSize;
    while (target.height > origHeight && size > MIN_FONT_SIZE) {
      size = Math.max(size - 0.5, MIN_FONT_SIZE);
      try { target.fontSize = size; } catch (_) { break; }
    }
  }

  const stillOverflows = target.height > origHeight;
  target.textAutoResize = "NONE";
  target.resize(origWidth, origHeight);

  if (!stillOverflows) return null;

  // ── Phase 2: still overflows at min font — caller must rewrite via Claude ──
  // Estimate char budget: chars per line × max lines that fit at MIN_FONT_SIZE
  const lineHeight   = MIN_FONT_SIZE * 1.35;
  const maxLines     = Math.floor(origHeight / lineHeight);
  const charsPerLine = Math.floor(origWidth  / (MIN_FONT_SIZE * 0.55));
  const charBudget   = Math.max(20, maxLines * charsPerLine);

  return {
    currentText: plainText,  // plain text currently in the node
    boxWidth:    origWidth,
    boxHeight:   origHeight,
    fontSize:    MIN_FONT_SIZE,
    charBudget,
  };
}

// ── Promise bridge: let the apply handler await a UI response ─────────────────
const pendingResolvers = {};
function waitForUI(type) {
  return new Promise((resolve) => { pendingResolvers[type] = resolve; });
}

// ── TG Design Customisation ───────────────────────────────────────────────────

var TG_PALETTES = {
  DATA_ANALYST:      [{ r:0.78, g:0.88, b:1.00 }, { r:0.88, g:0.94, b:1.00 }],
  ML_ENGINEER:       [{ r:0.78, g:0.88, b:1.00 }, { r:0.88, g:0.94, b:1.00 }],
  SOFTWARE_ENGINEER: [{ r:0.67, g:0.85, b:1.00 }, { r:0.85, g:0.95, b:1.00 }],
  MEDICAL:           [{ r:0.87, g:0.85, b:1.00 }, { r:0.93, g:0.91, b:1.00 }],
  LANGUAGE:          [{ r:0.78, g:0.94, b:0.86 }, { r:0.88, g:0.98, b:0.94 }],
};

var TG_ILLUS_TYPE = {
  DATA_ANALYST:      "chart",
  ML_ENGINEER:       "neural",
  SOFTWARE_ENGINEER: "code",
  MEDICAL:           "brain",
  LANGUAGE:          "speech",
};

// Per-variant illustration rotation (3 variants → 3 different illustrations)
var TG_ILLUS_VARIANTS = {
  DATA_ANALYST:      ["chart",  "neural", "code"],
  ML_ENGINEER:       ["neural", "chart",  "code"],
  SOFTWARE_ENGINEER: ["code",   "chart",  "neural"],
  MEDICAL:           ["brain",  "speech", "brain"],
  LANGUAGE:          ["speech", "brain",  "speech"],
};

// Find large colored ellipses/rectangles (background blobs)
function findColoredEllipses(root) {
  var result = [];
  function walk(node) {
    if ((node.type === "ELLIPSE" || node.type === "RECTANGLE") && node.width > 40 && node.height > 40) {
      var fills;
      try { fills = node.fills; } catch(_) { return; }
      if (fills && fills !== figma.mixed && fills.length > 0) {
        var f = fills[0];
        if (f && f.type === "SOLID" && f.color) {
          var c = f.color;
          var isLight  = c.r > 0.55 && c.g > 0.55 && c.b > 0.55;
          var notWhite = !(c.r > 0.95 && c.g > 0.95 && c.b > 0.95);
          var notBlack = !(c.r < 0.10 && c.g < 0.10 && c.b < 0.10);
          if (isLight && notWhite && notBlack) result.push(node);
        }
      }
    }
    if ("children" in node) node.children.forEach(walk);
  }
  if ("children" in root) root.children.forEach(walk);
  return result.slice(0, 3);
}

// Find the frame/group with the most vector children (the illustration)
function findIllustrationFrame(root) {
  var best = null;
  var bestScore = 0;
  var illustRe = /illust|icon|graphic|visual|art|symbol|character|svg/i;
  function walk(node, depth) {
    if (depth > 4) return;
    if ((node.type === "FRAME" || node.type === "GROUP") && "children" in node) {
      var score = illustRe.test(node.name) ? 15 : 0;
      score += dfsNodes(node).filter(function(n) {
        return n.type === "VECTOR" || n.type === "BOOLEAN_OPERATION";
      }).length;
      if (score > bestScore && score >= 4) { bestScore = score; best = node; }
    }
    if ("children" in node) node.children.forEach(function(c) { walk(c, depth + 1); });
  }
  if ("children" in root) root.children.forEach(function(c) { walk(c, 1); });
  return best;
}

function clearFrame(frame) {
  if (!("children" in frame)) return;
  var kids = Array.from(frame.children);
  for (var i = 0; i < kids.length; i++) { try { kids[i].remove(); } catch(_) {} }
}

// ── Illustration drawing functions ────────────────────────────────────────────

function drawBarChart(frame) {
  var w = frame.width, h = frame.height;
  var blue     = { r:0.05, g:0.60, b:1.00 };
  var darkBlue = { r:0.02, g:0.38, b:0.78 };
  var ltBlue   = { r:0.75, g:0.88, b:1.00 };
  var cx = w*0.10, cy = h*0.08, cw = w*0.80, ch = h*0.68;
  var barHeights = [0.45, 0.72, 0.55, 0.90, 0.62];
  var barSpacing = cw / 5, barW = cw / 9;
  // Grid lines
  for (var i = 0; i <= 2; i++) {
    var g = figma.createRectangle();
    g.x = cx; g.y = cy + ch*(i/2); g.resize(cw, 0.8);
    g.fills = [{ type:"SOLID", color:ltBlue, opacity:0.5 }];
    frame.appendChild(g);
  }
  // Bars
  for (var i = 0; i < 5; i++) {
    var bh = ch * barHeights[i];
    var bar = figma.createRectangle();
    bar.x = cx + i*barSpacing + barSpacing/2 - barW/2;
    bar.y = cy + ch - bh;
    bar.resize(barW, bh);
    bar.cornerRadius = 2;
    bar.fills = [{ type:"SOLID", color:blue, opacity:0.55 + i*0.08 }];
    frame.appendChild(bar);
  }
  // Trend line
  try {
    var pts = barHeights.map(function(bh, i) {
      return (cx + i*barSpacing + barSpacing/2).toFixed(1) + " " + (cy + ch - ch*bh).toFixed(1);
    });
    var vec = figma.createVector();
    vec.vectorPaths = [{ windingRule:"NONE", data:"M " + pts.join(" L ") }];
    vec.strokes = [{ type:"SOLID", color:darkBlue }];
    vec.strokeWeight = 1.5;
    vec.fills = [];
    frame.appendChild(vec);
  } catch(_) {}
  // X-axis
  var axis = figma.createRectangle();
  axis.x = cx; axis.y = cy+ch; axis.resize(cw, 1);
  axis.fills = [{ type:"SOLID", color:ltBlue }];
  frame.appendChild(axis);
}

function drawNeuralNet(frame) {
  var w = frame.width, h = frame.height;
  var blue   = { r:0.05, g:0.60, b:1.00 };
  var ltBlue = { r:0.75, g:0.88, b:1.00 };
  var layers = [
    { x: w*0.14, ys: [0.22, 0.42, 0.62, 0.82] },
    { x: w*0.50, ys: [0.18, 0.38, 0.58, 0.78] },
    { x: w*0.86, ys: [0.30, 0.52, 0.74] },
  ];
  var r = Math.min(w, h) * 0.042;
  // Connections
  for (var li = 0; li < layers.length - 1; li++) {
    var cur = layers[li], nxt = layers[li+1];
    for (var ai = 0; ai < cur.ys.length; ai++) {
      for (var bi = 0; bi < nxt.ys.length; bi++) {
        try {
          var conn = figma.createVector();
          conn.vectorPaths = [{ windingRule:"NONE",
            data:"M "+cur.x.toFixed(1)+" "+(h*cur.ys[ai]).toFixed(1)+" L "+nxt.x.toFixed(1)+" "+(h*nxt.ys[bi]).toFixed(1)
          }];
          conn.strokes = [{ type:"SOLID", color:ltBlue, opacity:0.35 }];
          conn.strokeWeight = 0.7;
          conn.fills = [];
          frame.appendChild(conn);
        } catch(_) {}
      }
    }
  }
  // Nodes
  for (var li = 0; li < layers.length; li++) {
    var layer = layers[li];
    for (var ni = 0; ni < layer.ys.length; ni++) {
      var circle = figma.createEllipse();
      circle.x = layer.x - r; circle.y = h*layer.ys[ni] - r;
      circle.resize(r*2, r*2);
      if (li === 1) {
        circle.fills = [{ type:"SOLID", color:blue, opacity:0.85 }];
        circle.strokes = [];
      } else {
        circle.fills = [{ type:"SOLID", color:{r:1,g:1,b:1}, opacity:0.9 }];
        circle.strokes = [{ type:"SOLID", color:blue }];
        circle.strokeWeight = 1.5;
      }
      frame.appendChild(circle);
    }
  }
}

function drawBrainOutline(frame) {
  var w = frame.width, h = frame.height;
  var purple   = { r:0.50, g:0.35, b:0.90 };
  var ltPurple = { r:0.85, g:0.80, b:1.00 };
  try {
    var brain = figma.createVector();
    brain.vectorPaths = [{ windingRule:"NONZERO",
      data:"M "+(w*0.50)+" "+(h*0.82)+
           " C "+(w*0.18)+" "+(h*0.82)+" "+(w*0.08)+" "+(h*0.60)+" "+(w*0.12)+" "+(h*0.44)+
           " C "+(w*0.16)+" "+(h*0.28)+" "+(w*0.30)+" "+(h*0.18)+" "+(w*0.50)+" "+(h*0.18)+
           " C "+(w*0.70)+" "+(h*0.18)+" "+(w*0.84)+" "+(h*0.28)+" "+(w*0.88)+" "+(h*0.44)+
           " C "+(w*0.92)+" "+(h*0.60)+" "+(w*0.82)+" "+(h*0.82)+" "+(w*0.50)+" "+(h*0.82)+" Z"
    }];
    brain.strokes = [{ type:"SOLID", color:purple }];
    brain.strokeWeight = 2;
    brain.fills = [{ type:"SOLID", color:ltPurple, opacity:0.30 }];
    frame.appendChild(brain);

    var wave = figma.createVector();
    wave.vectorPaths = [{ windingRule:"NONE",
      data:"M "+(w*0.16)+" "+(h*0.50)+
           " C "+(w*0.22)+" "+(h*0.43)+" "+(w*0.30)+" "+(h*0.57)+" "+(w*0.38)+" "+(h*0.50)+
           " C "+(w*0.44)+" "+(h*0.43)+" "+(w*0.48)+" "+(h*0.50)+" "+(w*0.49)+" "+(h*0.55)+
           " M "+(w*0.84)+" "+(h*0.50)+
           " C "+(w*0.78)+" "+(h*0.43)+" "+(w*0.70)+" "+(h*0.57)+" "+(w*0.62)+" "+(h*0.50)+
           " C "+(w*0.56)+" "+(h*0.43)+" "+(w*0.52)+" "+(h*0.50)+" "+(w*0.51)+" "+(h*0.55)
    }];
    wave.strokes = [{ type:"SOLID", color:purple, opacity:0.55 }];
    wave.strokeWeight = 1.5;
    wave.fills = [];
    frame.appendChild(wave);
  } catch(_) {}
}

function drawSpeechBubble(frame) {
  var w = frame.width, h = frame.height;
  var green   = { r:0.13, g:0.70, b:0.45 };
  var ltGreen = { r:0.75, g:0.95, b:0.85 };
  try {
    var bubble = figma.createRectangle();
    bubble.x = w*0.10; bubble.y = h*0.10;
    bubble.resize(w*0.80, h*0.55);
    bubble.cornerRadius = Math.min(w, h) * 0.12;
    bubble.fills = [{ type:"SOLID", color:ltGreen, opacity:0.5 }];
    bubble.strokes = [{ type:"SOLID", color:green }];
    bubble.strokeWeight = 2;
    frame.appendChild(bubble);

    var tail = figma.createVector();
    tail.vectorPaths = [{ windingRule:"NONZERO",
      data:"M "+(w*0.25)+" "+(h*0.65)+" L "+(w*0.18)+" "+(h*0.82)+" L "+(w*0.36)+" "+(h*0.65)+" Z"
    }];
    tail.fills = [{ type:"SOLID", color:ltGreen, opacity:0.5 }];
    tail.strokes = [{ type:"SOLID", color:green }];
    tail.strokeWeight = 1.5;
    frame.appendChild(tail);

    [0.27, 0.38, 0.49].forEach(function(yFrac, i) {
      var line = figma.createRectangle();
      line.x = w*0.20; line.y = h*yFrac;
      line.resize(w*(i===1 ? 0.35 : 0.50), h*0.04);
      line.cornerRadius = 2;
      line.fills = [{ type:"SOLID", color:green, opacity:0.65 }];
      frame.appendChild(line);
    });
  } catch(_) {}
}

function drawCodeBrackets(frame) {
  var w = frame.width, h = frame.height;
  var blue   = { r:0.05, g:0.60, b:1.00 };
  var ltBlue = { r:0.75, g:0.88, b:1.00 };
  try {
    var lb = figma.createVector();
    lb.vectorPaths = [{ windingRule:"NONE",
      data:"M "+(w*0.40)+" "+(h*0.22)+" L "+(w*0.22)+" "+(h*0.50)+" L "+(w*0.40)+" "+(h*0.78)
    }];
    lb.strokes = [{ type:"SOLID", color:blue }];
    lb.strokeWeight = 4; lb.fills = [];
    frame.appendChild(lb);

    var rb = figma.createVector();
    rb.vectorPaths = [{ windingRule:"NONE",
      data:"M "+(w*0.60)+" "+(h*0.22)+" L "+(w*0.78)+" "+(h*0.50)+" L "+(w*0.60)+" "+(h*0.78)
    }];
    rb.strokes = [{ type:"SOLID", color:blue }];
    rb.strokeWeight = 4; rb.fills = [];
    frame.appendChild(rb);

    var slash = figma.createVector();
    slash.vectorPaths = [{ windingRule:"NONE",
      data:"M "+(w*0.56)+" "+(h*0.24)+" L "+(w*0.44)+" "+(h*0.76)
    }];
    slash.strokes = [{ type:"SOLID", color:ltBlue }];
    slash.strokeWeight = 3; slash.fills = [];
    frame.appendChild(slash);
  } catch(_) {}
}

// Apply TG-specific design changes: recolor blobs + swap illustration
function customizeDesign(frame, tgCategory, variantIndex) {
  var palette     = TG_PALETTES[tgCategory];
  var illustTypes = TG_ILLUS_VARIANTS[tgCategory] || [TG_ILLUS_TYPE[tgCategory]];
  var illustType  = illustTypes[(variantIndex || 0) % illustTypes.length];

  if (palette) {
    var blobs = findColoredEllipses(frame);
    for (var i = 0; i < blobs.length; i++) {
      var color = palette[i % palette.length];
      try {
        var origFills = blobs[i].fills;
        var opacity = (origFills && origFills !== figma.mixed && origFills.length > 0 && origFills[0].opacity != null)
          ? origFills[0].opacity : 0.5;
        blobs[i].fills = [{ type:"SOLID", color:color, opacity:opacity }];
      } catch(_) {}
    }
  }

  if (illustType) {
    var illustFrame = findIllustrationFrame(frame);
    if (illustFrame) {
      clearFrame(illustFrame);
      if      (illustType === "chart")  drawBarChart(illustFrame);
      else if (illustType === "neural") drawNeuralNet(illustFrame);
      else if (illustType === "brain")  drawBrainOutline(illustFrame);
      else if (illustType === "speech") drawSpeechBubble(illustFrame);
      else if (illustType === "code")   drawCodeBrackets(illustFrame);
    }
  }
}

// ── State ─────────────────────────────────────────────────────────────────────
let baseFrameId = null;

// ── Message Handler ───────────────────────────────────────────────────────────
figma.ui.onmessage = async (msg) => {

  // ── SAVE API KEY ────────────────────────────────────────────────────────────
  if (msg.type === "save-key") {
    figma.clientStorage.setAsync("claude_api_key", msg.key);
    return;
  }

  // ── RESOLVE PENDING PROMISES (UI responses) ─────────────────────────────────
  if (pendingResolvers[msg.type]) {
    const resolve = pendingResolvers[msg.type];
    delete pendingResolvers[msg.type];
    resolve(msg);
    return;
  }

  // ── READ SELECTION ──────────────────────────────────────────────────────────
  if (msg.type === "read-selection") {
    const sel = figma.currentPage.selection;
    if (!sel.length) {
      figma.ui.postMessage({ type: "error", message: "Select a frame in Figma first." });
      return;
    }
    const node = sel[0];
    baseFrameId = node.id;
    figma.ui.postMessage({ type: "frame-data", tree: extractTree(node, ""), name: node.name });
    return;
  }

  // ── APPLY MODIFICATIONS ─────────────────────────────────────────────────────
  if (msg.type === "apply") {
    const { variants, label } = msg;
    // variants: [{textUpdates, tgCategory, variantIndex, variantLabel}, ...]

    if (!baseFrameId) {
      figma.ui.postMessage({ type: "error", message: "No base frame loaded." });
      return;
    }
    const base = await figma.getNodeByIdAsync(baseFrameId);
    if (!base) {
      figma.ui.postMessage({ type: "error", message: "Base frame not found — was it deleted?" });
      return;
    }

    // Find rightmost existing sibling so variants don't overlap anything
    var startX = base.x + base.width;
    var parent = base.parent || figma.currentPage;
    if ("children" in parent) {
      for (var si = 0; si < parent.children.length; si++) {
        var sib = parent.children[si];
        if ("x" in sib && "width" in sib) {
          var sibRight = sib.x + sib.width;
          if (sibRight > startX) startX = sibRight;
        }
      }
    }

    // DFS index map built once from base frame
    const baseNodes = dfsNodes(base);
    const idToIndex = {};
    baseNodes.forEach((n, i) => { idToIndex[n.id] = i; });

    let totalApplied = 0, totalFailed = 0;
    const clones = [];

    for (let vi = 0; vi < variants.length; vi++) {
      const variant = variants[vi];

      // Clone and position
      const clone = base.clone();
      clone.x = startX + 80 + vi * (base.width + 80);
      clone.y = base.y;
      (base.parent || figma.currentPage).appendChild(clone);

      const cloneNodes = dfsNodes(clone);
      let applied = 0, failed = 0;

      // Apply text updates
      for (const [originalId, newText] of Object.entries(variant.textUpdates || {})) {
        if (!newText) continue;
        const idx = idToIndex[originalId];
        if (idx === undefined) continue;
        const target = cloneNodes[idx];
        if (!target || target.type !== "TEXT") continue;

        try {
          const { text: plainText, boldRanges } = parseBold(newText);
          const family = getFontFamily(target);
          await loadAllFonts(target);
          if (boldRanges.length) {
            try { await figma.loadFontAsync({ family, style: "Bold" }); } catch (_) {
              try { await figma.loadFontAsync({ family: "Inter", style: "Bold" }); } catch (_) {}
            }
          }
          await setTextWithFit(target, plainText, boldRanges, family);
          applied++;
        } catch (e) {
          console.error("Failed to update layer:", originalId, e.message);
          failed++;
        }
      }

      totalApplied += applied;
      totalFailed  += failed;

      // Design customisation — different illustration per variant
      if (variant.tgCategory && variant.tgCategory !== "GENERAL") {
        try { customizeDesign(clone, variant.tgCategory, vi); } catch(e) { console.error("Customize error:", e.message); }
      }

      clone.name = (variant.variantLabel ? variant.variantLabel + " — " : (label ? label + " — " : "")) + base.name;
      clones.push(clone);
    }

    // Select & zoom all clones
    figma.currentPage.selection = clones;
    figma.viewport.scrollAndZoomIntoView(clones);

    figma.ui.postMessage({ type: "done", applied: totalApplied, failed: totalFailed, count: clones.length });
    return;
  }

  // ── CLOSE ───────────────────────────────────────────────────────────────────
  if (msg.type === "close") figma.closePlugin();
};
