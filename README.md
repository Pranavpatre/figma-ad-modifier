# Figma Ad Modifier

Figma plugin that automates Outlier/Scale AI ad creative production. Given a base frame and a target group, it classifies the audience, generates three copy variants via Claude API, clones the base frame three times, and applies design customizations — all without leaving Figma.

---

## What It Does

```
Select base ad frame in Figma
    ↓
Enter Claude API key + target group context
    ↓
Classify TG (ML engineer / medical / legal / data analyst / language / software / general)
    ↓
Generate 3 copy variants via Claude API
    → Angle A: Expertise / AI Experience Hook
    → Angle B: Earnings / Social Proof Hook
    → Angle C: Flexibility / Lifestyle Hook
    ↓
Clone base frame × 3 in Figma
    ↓
Apply design per variant
    → Update headline and subheadline text layers
    → Apply TG-specific color palette
    → Swap illustration variant
    ↓
Export-ready ad frames in Figma canvas
```

---

## Features

- **Auto TG classification** — keyword-based regex maps cohort names to known TG profiles (ML_ENGINEER, MEDICAL, LEGAL, DATA_ANALYST, LANGUAGE, SOFTWARE_ENGINEER, GENERAL)
- **3-angle copy system** — generates A/B/C variants in one shot; each angle has a distinct opener pattern (question / bold stat / lifestyle declaration)
- **Outlier vocabulary enforcement** — Claude prompt bakes in the full prohibited/approved word list (job→task, compensation→payment, etc.)
- **Figma frame cloning** — duplicates the base node 3× and positions variants side-by-side on the canvas
- **TG-specific design** — applies color palettes and illustration variants matching the audience profile
- **Bold text support** — `**bold**` markdown in Claude output is parsed and applied as Figma font weight ranges
- **Persistent API key** — saves Claude key to Figma client storage, no re-entry on reload

---

## Plugin Structure

```
├── manifest.json           # Figma plugin manifest
├── code.js                 # Plugin main thread — handles Figma API calls
├── ui.html                 # Plugin UI — form, API calls to Claude, messaging
├── logo.svg                # Outlier wordmark
└── Ad Modifier.png         # Plugin cover image
```

**`code.js`** — runs in the Figma sandbox. Receives messages from the UI, handles all Figma API calls: font loading, text layer updates, frame cloning, design customization.

**`ui.html`** — runs in the browser iframe. Contains the form, calls the Claude API directly (CORS-safe), classifies the TG, builds the copy prompt, and posts results back to `code.js`.

---

## Setup

### 1. Install in Figma

1. In Figma desktop, go to **Plugins → Development → Import plugin from manifest**
2. Select `manifest.json` from this folder

### 2. Get a Claude API key

Get one from [console.anthropic.com](https://console.anthropic.com). The plugin saves it locally in Figma — it is never sent anywhere except directly to the Anthropic API.

### 3. Prepare your base frame

The plugin expects a base ad frame with:
- A text layer containing the **headline** (plugin searches for layers named `headline`, `Headline`, `HEADLINE`, or `title`)
- A text layer containing the **subheadline** (plugin searches for `subheadline`, `Subheadline`, `subtitle`, `body`)

Select this frame before running the plugin.

---

## How to Use

1. Select the base ad frame in Figma
2. Open the plugin via **Plugins → Figma Ad Modifier**
3. Paste your Claude API key (saved for future sessions)
4. Enter a brief description of the target audience (e.g. "Indian ML engineers", "nurses in the Philippines")
5. Click **Generate**
6. The plugin clones the frame 3× and fills in the A/B/C copy variants

---

## Copy Angles

| Angle | Hook | Pattern |
|-------|------|---------|
| A | Expertise / AI Experience | Question or situation recognition → opportunity |
| B | Earnings / Social Proof | Bold earnings claim or peer stat → aspirational pull |
| C | Flexibility / Lifestyle | Bold lifestyle declaration → income claim |

**Real examples:**
- A: *"In between ML/Python tasks? Looking for AI experience?"*
- B: *"Over 1000 med grads paid. We've paid out $500M+."*
- C: *"Don't run your life on a 9-5."*

---

## TG Classification

The plugin automatically classifies the target group based on keywords in the audience description:

| TG Category | Keywords |
|-------------|----------|
| ML_ENGINEER | machine learning, ml engineer, data scientist, python, pytorch, tensorflow, ai researcher |
| MEDICAL | doctor, physician, nurse, medical, clinical, pharmacist, radiologist, cardiologist |
| LEGAL | lawyer, attorney, legal, paralegal, law, compliance, litigation |
| DATA_ANALYST | data analyst, business analyst, sql, power bi, tableau, statistician |
| LANGUAGE | translator, linguist, bilingual, native speaker, language |
| SOFTWARE_ENGINEER | software engineer, developer, backend, frontend, full-stack, devops |
| GENERAL | (catch-all) |

---

## Vocabulary Rules

All Claude-generated copy enforces Outlier's approved vocabulary:

| Never Use | Always Use |
|-----------|------------|
| Job, role, position | Task, opportunity |
| Compensation | Payment |
| Required | Strongly encouraged |
| Training, growth | Become familiar with project guidelines |
| Bonus | Reward |
| Interview | Screening |
| Assign | Match |

---

## Connection to the Campaign Bot

This plugin is the creative production component of the broader [LinkedIn Ad Campaign Bot](https://github.com/Pranavpatre/linkedin-ad-campaign-bot). The campaign bot identifies high-converting contributor segments via statistical analysis, then calls this plugin's logic (ported to Python in `figma_creative.py`) to generate ad frames programmatically before launching LinkedIn campaigns.
