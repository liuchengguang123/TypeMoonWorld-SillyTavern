export const REQUIRED_MARKERS = Object.freeze([
    '<summary>当前信息</summary>',
    '世界线偏离度',
    '<summary>📜 魔术师档案</summary>',
    '<summary>超维镌刻</summary>',
    '<summary>👥',
    '<summary>里世界风闻</summary>',
    '命运选择',
    '<summary>星记忆回廊 (核心 | STM)</summary>',
]);

const FORMAT_VERSION = '2';
const LEGACY_BODY_OPEN = '<div class="tm-source-response-body">';
const LEGACY_SUFFIX_START = '<details><summary>📜 魔术师档案</summary><pre></pre></details>';

function stripHtmlFence(value) {
    const text = String(value ?? '').trim();
    const match = text.match(/^```(?:html)?\s*([\s\S]*?)\s*```$/i);
    return match ? match[1].trim() : text;
}

function stripTaskMarkers(value) {
    return String(value ?? '')
        .replace(/<!--\s*task\s+initiate\s*-->/gi, '')
        .replace(/<!--\s*task\s+end\s*-->/gi, '')
        .trim();
}

function unwrapLegacyRepair(value) {
    const text = String(value ?? '');
    if (!text.includes('tm-format-repaired') || !text.includes(LEGACY_BODY_OPEN)) return text;

    const bodyStart = text.indexOf(LEGACY_BODY_OPEN) + LEGACY_BODY_OPEN.length;
    const suffixStart = text.lastIndexOf(LEGACY_SUFFIX_START);
    if (suffixStart <= bodyStart) return text;

    let body = text.slice(bodyStart, suffixStart).trim();
    if (body.endsWith('</div>')) body = body.slice(0, -6).trimEnd();
    return body;
}

function removeVisibleReasoning(value) {
    return String(value ?? '').replace(
        /<details(?:\s+[^>]*)?>\s*<summary>\s*思维链（CoT）\s*<\/summary>[\s\S]*?<\/details>\s*/gi,
        '',
    );
}

function normalizeChoicePanel(value) {
    return String(value ?? '').replace(
        /<details(?:\s+[^>]*)?>\s*<summary>\s*命运选择\s*<\/summary>\s*<pre(?:\s+[^>]*)?>([\s\S]*?)<\/pre>\s*<\/details>/gi,
        '<section class="destiny-choice-panel"><h3>命运选择</h3><pre>$1</pre></section>',
    );
}

function normalizePrimaryPanels(value) {
    return String(value ?? '')
        .replace(/<details(?:\s+open)?(?:\s+[^>]*)?>\s*(<summary>\s*当前信息\s*<\/summary>)/i, '<details open>$1')
        .replace(/<details(?:\s+open)?(?:\s+[^>]*)?>\s*(<summary>\s*[^<]*世界线偏离度[^<]*<\/summary>)/i, '<details open>$1');
}

function wrapNarrative(value) {
    const text = String(value ?? '');
    if (text.includes('class="tm-story-box"')) return text;

    const profileIndex = text.indexOf('<details><summary>📜 魔术师档案</summary>');
    if (profileIndex < 0) return text;

    const prefix = text.slice(0, profileIndex);
    const deviation = /<details(?:\s+open)?(?:\s+[^>]*)?>\s*<summary>\s*[^<]*世界线偏离度[^<]*<\/summary>[\s\S]*?<\/details>/i.exec(prefix);
    if (!deviation || deviation.index === undefined) return text;

    const narrativeStart = deviation.index + deviation[0].length;
    const narrative = prefix.slice(narrativeStart).trim();
    if (!narrative) return text;
    return `${prefix.slice(0, narrativeStart)}\n<section class="tm-story-box">${narrative}</section>\n${text.slice(profileIndex)}`;
}

function unwrapCurrentShell(value) {
    const text = String(value ?? '');
    if (!text.includes(`data-tm-format-version="${FORMAT_VERSION}"`)) return null;
    const bodyStart = text.indexOf(LEGACY_BODY_OPEN);
    const shellEnd = text.lastIndexOf('\n<!--task end-->');
    if (bodyStart < 0 || shellEnd <= bodyStart) return null;
    return text.slice(bodyStart + LEGACY_BODY_OPEN.length, shellEnd).replace(/<\/div>\s*$/, '').trim();
}

function cleanSource(value) {
    const unwrapped = unwrapLegacyRepair(stripHtmlFence(value));
    const cleaned = normalizeChoicePanel(removeVisibleReasoning(stripTaskMarkers(unwrapped)));
    return wrapNarrative(normalizePrimaryPanels(cleaned)).trim();
}

export function inspectAssistantFormat(value) {
    const text = cleanSource(value);
    const missing = REQUIRED_MARKERS.filter(marker => !text.includes(marker));
    return { complete: missing.length === 0, missing, text };
}

function renderShell(text, report) {
    const state = report.complete ? 'complete' : 'partial';
    const status = report.complete ? '结构完整' : '已保留模型原文';
    return `<div class="tm-response-shell tm-format-${state}" data-tm-format="${state}" data-tm-format-version="${FORMAT_VERSION}">
<!--task initiate-->
<header class="tm-response-toolbar">
  <div><span class="tm-response-eyebrow">TYPEMOON WORLD ARCHIVE</span><strong> 灵子记录 · 实时演算</strong></div>
  <span class="tm-format-badge">${status}</span>
</header>
<div class="tm-source-response-body">${text}</div>
<!--task end-->
</div>`;
}

export function normalizeAssistantMessage(value, { repair = true } = {}) {
    const raw = stripHtmlFence(value);
    if (raw.includes(`data-tm-format-version="${FORMAT_VERSION}"`)) {
        const body = unwrapCurrentShell(raw);
        if (body !== null) {
            const cleaned = cleanSource(body);
            const report = inspectAssistantFormat(cleaned);
            const output = renderShell(report.text, report);
            return { ...report, repaired: false, output: output === raw ? raw : output };
        }
        const report = inspectAssistantFormat(raw);
        return { ...report, repaired: false, output: raw };
    }

    const legacy = raw.includes('tm-format-repaired') && raw.includes(LEGACY_BODY_OPEN);
    const report = inspectAssistantFormat(raw);
    if (!repair && !report.complete && !legacy) {
        return { ...report, repaired: false, output: raw };
    }

    return {
        ...report,
        repaired: legacy || !report.complete,
        output: renderShell(report.text, report),
    };
}
