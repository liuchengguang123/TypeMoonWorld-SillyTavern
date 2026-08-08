import { normalizeAssistantMessage } from './format-guard.js';

const MODULE_NAME = 'TypeMoonWorld';
const MODULE_PATH = `third-party/${MODULE_NAME}`;
const ASSET_PATH = new URL('.', import.meta.url).href.replace(/\/$/, '');
const PROMPT_KEY = 'tm-world-v5-format-contract';
const CHANNEL = 'TM_WORLD_V1';
const BUNDLED_CARD_NAME = '型月大世界·Fate V5.4';
const BUNDLED_CARD_FILE = 'fate_type_moon_world_v3.png';
const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    enforceFormat: true,
    repairMissing: true,
});

let context;
let settings;
let active = false;
let modal;
let modalFrame;
let launcher;
let decorationObserver;
let decorationFrame = 0;

function notify(message, kind = 'info') {
    const toast = globalThis.toastr?.[kind];
    if (typeof toast === 'function') toast(message, '型月大世界');
    else console[kind === 'error' ? 'error' : 'log'](`[TypeMoonWorld] ${message}`);
}

function currentCharacter() {
    const id = context?.characterId;
    const direct = id === undefined || id === null ? null : context.characters?.[id];
    if (direct) return direct;
    const activeName = String(context?.name2 || '').trim();
    if (!activeName) return null;
    return context.characters?.find(character => {
        const data = character?.data || character;
        return String(data?.name || character?.name || '').trim() === activeName;
    }) || null;
}

function currentCardData() {
    const character = currentCharacter();
    return character?.data || character || null;
}

function sourcePromptBundle() {
    const archive = currentCardData()?.extensions?.tm_archive;
    const documents = archive?.source_documents || {};
    const findSource = prefix => Object.entries(documents).find(([name]) => name.startsWith(prefix))?.[1] || '';
    const prelude = findSource('01_');
    const mainPrompt = archive?.prompt_materials?.main_prompt_reference_fixed || findSource('03_');
    const postHistory = archive?.prompt_materials?.post_history_source || findSource('02_');
    if (!prelude || !mainPrompt || !postHistory) return '';
    return [prelude, mainPrompt, postHistory].join('\n\n');
}

function cardAlreadyCarriesSourcePrompts() {
    const data = currentCardData();
    const archive = data?.extensions?.tm_archive;
    const promptMaterials = archive?.prompt_materials || {};
    const mainPrompt = promptMaterials.main_prompt_reference_fixed || '';
    const postHistory = promptMaterials.post_history_source || '';
    const systemPrompt = String(data?.system_prompt || '');
    const nativePostHistory = String(data?.post_history_instructions || '');
    return Boolean(
        mainPrompt && postHistory &&
        systemPrompt.includes(mainPrompt) &&
        nativePostHistory.trim() === String(postHistory).trim()
    );
}

function modEntries() {
    const entries = currentCardData()?.character_book?.entries || [];
    return entries.filter(entry => Array.isArray(entry.keys) && entry.keys.some(key => /^\[\[TM_MOD:[a-z0-9_]+\]\]$/.test(key)));
}

function activeModMarkers() {
    const stored = context?.chatMetadata?.[MODULE_NAME]?.activeModMarkers;
    return Array.isArray(stored) ? stored.filter(marker => /^\[\[TM_MOD:[a-z0-9_]+\]\]$/.test(marker)) : [];
}

function activeModEntries() {
    const selected = new Set(activeModMarkers());
    return modEntries().filter(entry => entry.keys.some(key => selected.has(key)));
}

function generationPromptBundle() {
    // The V3 card already places 01+03 in system_prompt and 02 in
    // post_history_instructions.  Injecting the archive a second time wastes
    // context and can make the model echo format sections.  Retain the bundle
    // only as a compatibility fallback for cards missing those native fields.
    const base = cardAlreadyCarriesSourcePrompts() ? '' : sourcePromptBundle();
    const selectedMods = activeModEntries().map(entry => entry.content).filter(Boolean);
    return [base, ...selectedMods].filter(Boolean).join('\n\n');
}

function updateActiveModsFromProfile(text) {
    const value = String(text || '');
    const known = new Set(modEntries().flatMap(entry => entry.keys));
    const selected = Array.from(new Set(value.match(/\[\[TM_MOD:[a-z0-9_]+\]\]/g) || []))
        .filter(marker => known.has(marker));
    context.chatMetadata ??= {};
    context.chatMetadata[MODULE_NAME] ??= {};
    context.chatMetadata[MODULE_NAME].activeModMarkers = selected;
    context.saveMetadataDebounced?.();
    setPromptState();
}

function isProfileMessage(text) {
    const value = String(text || '');
    return value.includes('【已启用Mod】') || value.includes('MAGUS PROFILE') || value.includes('SERVANT STATUS') || /\[\[TM_MOD:[a-z0-9_]+\]\]/.test(value);
}

function isTargetCharacter() {
    const character = currentCharacter();
    const data = character?.data || character;
    const name = String(data?.name || character?.name || context?.name2 || '').trim();
    const version = String(data?.character_version || character?.character_version || '');
    const greeting = String(context?.chat?.[0]?.mes || '');
    return Boolean(
        name === '型月大世界·Fate V5.4' ||
        (data?.extensions?.tm_archive && version.startsWith('5.4-card-v3')) ||
        greeting.includes('class="tm-fate-app"')
    );
}

function setPromptState() {
    const latestContext = globalThis.SillyTavern?.getContext?.();
    if (latestContext) context = latestContext;
    active = Boolean(settings?.enabled && isTargetCharacter());
    const prompt = active && settings.enforceFormat ? generationPromptBundle() : '';
    context.setExtensionPrompt(PROMPT_KEY, prompt, 1, 0, false, 0);
    launcher?.classList.toggle('tm-active', active);
    if (launcher) launcher.textContent = active ? 'TypeMoon 建档' : '一键安装型月角色卡';
    updateSettingsStatus();
    if (!active) closeModal();
}

function updateSettingsStatus() {
    const status = document.getElementById('tm-setting-status');
    if (!status) return;
    if (active) {
        if (settings.enforceFormat && sourcePromptBundle()) {
            const selected = activeModEntries().map(entry => entry.name);
            const modStatus = selected.length ? `已持续启用 Mod：${selected.join('、')}。` : '当前没有启用 Mod。';
            const sourceStatus = cardAlreadyCarriesSourcePrompts()
                ? '卡片已原生挂载 01/03/02，扩展不再重复注入。'
                : '卡片缺少原生提示词字段，扩展已启用兼容注入。';
            status.textContent = `当前已匹配“${currentCharacter()?.name || '型月大世界'}”；${sourceStatus}${modStatus}`;
        } else if (settings.enforceFormat) {
            status.textContent = '已匹配角色，但卡内 01/02/03 源提示词不完整；未注入任何替代内容。';
        } else {
            status.textContent = '当前已匹配角色；网页前端有效，源提示词重载已手动关闭。';
        }
    } else {
        status.textContent = '仅在“型月大世界·Fate V5.4”角色聊天中启用，不影响其他角色。';
    }
}

function updateSwipe(message, value) {
    if (!Array.isArray(message.swipes)) return;
    const index = Number(message.swipe_id);
    if (Number.isInteger(index) && index >= 0 && index < message.swipes.length) {
        message.swipes[index] = value;
    }
}

function guardMessage(messageId) {
    if (!active || !settings.enforceFormat) return { changed: false, message: null };
    const id = Number(messageId);
    const message = context.chat?.[id];
    if (!message || message.is_user || message.is_system) return { changed: false, message };
    if (String(message.mes || '').includes('class="tm-fate-app"')) return { changed: false, message };
    if (message.extra?.type === 'narrator' && id === 0) return { changed: false, message };

    const result = normalizeAssistantMessage(message.mes, { repair: settings.repairMissing });
    const changed = result.output !== message.mes;
    if (changed) {
        message.mes = result.output;
        updateSwipe(message, result.output);
    }
    message.extra ??= {};
    message.extra.tm_format_guard = {
        version: 2,
        complete: result.complete,
        repaired: result.repaired,
        missing: result.missing,
    };
    return { changed, message, result };
}

function decorateMessageDom(messageId) {
    const id = Number(messageId);
    const textNode = document.querySelector(`.mes[mesid="${id}"] .mes_text`);
    const shell = textNode?.querySelector('.tm-response-shell, .custom-tm-response-shell');
    const body = shell?.querySelector('.tm-source-response-body, .custom-tm-source-response-body');
    if (!body) return;
    if (shell.dataset.tmDecorated === 'true') return;

    const details = Array.from(body.querySelectorAll('details'));
    for (const block of details) {
        const label = block.querySelector(':scope > summary')?.textContent?.trim() || '';
        if (label.includes('当前信息') || label.includes('世界线偏离度')) block.setAttribute('open', '');
        else block.removeAttribute('open');
    }

    if (!body.querySelector(':scope > .tm-story-box, :scope > .custom-tm-story-box')) {
        const nodes = Array.from(body.childNodes);
        const profileIndex = nodes.findIndex(node =>
            node.nodeType === Node.ELEMENT_NODE &&
            node.matches?.('details') &&
            node.querySelector(':scope > summary')?.textContent?.includes('魔术师档案'));
        const end = profileIndex >= 0 ? profileIndex : nodes.length;
        let structuralEnd = -1;
        for (let index = 0; index < end; index += 1) {
            const node = nodes[index];
            const label = node.nodeType === Node.ELEMENT_NODE && node.matches?.('details')
                ? node.querySelector(':scope > summary')?.textContent || ''
                : '';
            if (label.includes('当前信息') || label.includes('世界线偏离度')) structuralEnd = index;
        }
        const storyNodes = nodes.slice(structuralEnd + 1, end).filter(node => {
            if (node.nodeType === Node.TEXT_NODE) return Boolean(node.textContent?.trim());
            return node.nodeType === Node.ELEMENT_NODE;
        });
        if (storyNodes.length) {
            const story = document.createElement('section');
            story.className = 'tm-story-box';
            body.insertBefore(story, storyNodes[0]);
            for (const node of storyNodes) story.appendChild(node);
        }
    }

    const choicePanel = body.querySelector('.destiny-choice-panel, .custom-destiny-choice-panel');
    if (choicePanel && !choicePanel.querySelector('.tm-choice-grid, .custom-tm-choice-grid')) {
        const source = choicePanel.querySelector('pre');
        const matches = Array.from(String(source?.textContent || '').matchAll(/(?:^|\n)\s*(?:▪️\s*)?([A-F])[.、:：]\s*([^\n]+(?:\n(?!\s*(?:▪️\s*)?[A-F][.、:：])[^\n]+)*)/g));
        if (matches.length) {
            const grid = document.createElement('div');
            grid.className = 'tm-choice-grid';
            for (const match of matches) {
                const item = document.createElement('article');
                item.className = 'tm-choice-item';
                item.innerHTML = `<b>${match[1]}</b><span></span>`;
                item.querySelector('span').textContent = match[2].trim();
                grid.appendChild(item);
            }
            source.replaceWith(grid);
        }
    }
    shell.dataset.tmDecorated = 'true';
}

function decorateAllRenderedMessages() {
    if (!active || !settings.enforceFormat) return;
    for (const row of document.querySelectorAll('.mes[mesid]')) {
        decorateMessageDom(row.getAttribute('mesid'));
    }
}

function installDecorationObserver() {
    const chat = document.getElementById('chat');
    if (!chat || decorationObserver) return;
    decorationObserver = new MutationObserver(() => {
        if (decorationFrame) return;
        decorationFrame = window.requestAnimationFrame(() => {
            decorationFrame = 0;
            decorateAllRenderedMessages();
        });
    });
    decorationObserver.observe(chat, { childList: true, subtree: true });
}

function renderMessage(messageId) {
    const id = Number(messageId);
    const message = context.chat?.[id];
    if (!message || message.is_user || message.is_system) return;
    const textNode = document.querySelector(`.mes[mesid="${id}"] .mes_text`);
    if (!textNode) return;
    const html = context.messageFormatting(
        message.extra?.display_text || message.mes,
        message.name || '',
        Boolean(message.is_system),
        Boolean(message.is_user),
        id,
        {},
        false,
    );
    textNode.innerHTML = html;
    textNode.closest('.mes')?.classList.add('tm-guarded-message');
    decorateMessageDom(id);
}

async function migrateRenderedMessages() {
    if (!active || !settings.enforceFormat) return;
    let changed = false;
    for (let id = 0; id < (context.chat?.length || 0); id += 1) {
        const result = guardMessage(id);
        changed = result.changed || changed;
        renderMessage(id);
    }
    if (changed) await context.saveChat();
}

function onChatChanged() {
    setPromptState();
    window.setTimeout(() => migrateRenderedMessages().catch(error => {
        console.error('[TypeMoonWorld] chat migration failed', error);
    }), 180);
}

async function onMessageReceived(messageId, type) {
    if (type === 'first_message') return;
    guardMessage(messageId);
}

function onUserMessage(messageId) {
    if (!active) return;
    const message = context.chat?.[Number(messageId)];
    if (message?.is_user && isProfileMessage(message.mes)) updateActiveModsFromProfile(message.mes);
}

function onCharacterMessageRendered(messageId, type) {
    if (type === 'first_message') return;
    if (!active || !settings.enforceFormat) return;
    guardMessage(messageId);
    renderMessage(messageId);
}

async function onMessageChanged(messageId) {
    if (!active || !settings.enforceFormat) return;
    const { changed } = guardMessage(messageId);
    renderMessage(messageId);
    if (changed) await context.saveChat();
}

function getModal() {
    if (modal) return modal;
    modal = document.createElement('div');
    modal.id = 'tm-world-modal';
    modal.className = 'tm-world-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', 'TypeMoon 根源续接网页前端');
    modal.innerHTML = `
      <div class="tm-world-modal__panel">
        <header class="tm-world-modal__head">
          <div class="tm-world-modal__title">TypeMoon 根源续接 Ver 5.4</div>
          <div class="tm-world-modal__hint">档案可直接插入酒馆输入框</div>
          <button type="button" class="tm-world-modal__close" aria-label="关闭">×</button>
        </header>
        <iframe title="TypeMoon 根源续接 Ver 5.4" sandbox="allow-scripts allow-same-origin allow-forms allow-modals"></iframe>
      </div>`;
    document.body.appendChild(modal);
    modalFrame = modal.querySelector('iframe');
    modal.querySelector('.tm-world-modal__close').addEventListener('click', closeModal);
    modal.addEventListener('click', event => {
        if (event.target === modal) closeModal();
    });
    return modal;
}

function openModal(route = 'home') {
    if (!active) {
        notify('请先进入“型月大世界·Fate V5.4”角色聊天。', 'warning');
        return;
    }
    const box = getModal();
    const safeRoute = ['home', 'world', 'timeline', 'servant-timeline', 'characters', 'roll', 'profile', 'servant-profile', 'log'].includes(route) ? route : 'home';
    const src = `${ASSET_PATH}/frontend.html#${encodeURIComponent(safeRoute)}`;
    if (modalFrame.getAttribute('src') !== src) modalFrame.setAttribute('src', src);
    box.classList.add('tm-open');
    document.documentElement.classList.add('tm-modal-open');
}

function closeModal() {
    modal?.classList.remove('tm-open');
    document.documentElement.classList.remove('tm-modal-open');
}

function bundledCharacterId() {
    return context?.characters?.findIndex(character => {
        const data = character?.data || character;
        return String(data?.name || character?.name || '').trim() === BUNDLED_CARD_NAME;
    }) ?? -1;
}

async function installBundledCharacter(button) {
    const originalText = button?.textContent || '';
    if (button) {
        button.disabled = true;
        button.textContent = '正在安装角色卡…';
    }
    try {
        context = globalThis.SillyTavern?.getContext?.() || context;
        let characterId = bundledCharacterId();
        if (characterId < 0) {
            const cardResponse = await fetch(`${ASSET_PATH}/assets/${BUNDLED_CARD_FILE}`, { cache: 'no-store' });
            if (!cardResponse.ok) throw new Error(`角色卡资源读取失败：HTTP ${cardResponse.status}`);
            const cardBlob = await cardResponse.blob();
            const cardFile = new File([cardBlob], BUNDLED_CARD_FILE, { type: 'image/png' });
            const formData = new FormData();
            formData.append('avatar', cardFile);
            formData.append('file_type', 'png');
            formData.append('user_name', context.name1 || 'User');
            const result = await fetch('/api/characters/import', {
                method: 'POST',
                body: formData,
                headers: context.getRequestHeaders({ omitContentType: true }),
                cache: 'no-cache',
            });
            if (!result.ok) throw new Error((await result.text()) || `角色卡导入失败：HTTP ${result.status}`);
            await context.getCharacters();
            context = globalThis.SillyTavern?.getContext?.() || context;
            characterId = bundledCharacterId();
        }
        if (characterId < 0) throw new Error('角色卡已经上传，但酒馆未能刷新角色列表。请刷新页面后重试。');
        await context.selectCharacterById(characterId);
        window.setTimeout(() => {
            setPromptState();
            openModal('home');
        }, 700);
        notify('型月角色卡已就绪，正在打开建档页面。', 'success');
    } catch (error) {
        console.error('[TypeMoonWorld] bundled card install failed', error);
        notify(`一键安装失败：${error.message || error}`, 'error');
    } finally {
        if (button) {
            button.disabled = false;
            button.textContent = originalText || '一键安装型月角色卡';
        }
    }
}

async function runSelfCheck(button) {
    const status = document.getElementById('tm-self-check-status');
    const originalText = button?.textContent || '';
    if (button) {
        button.disabled = true;
        button.textContent = '正在检查…';
    }
    if (status) status.textContent = '正在检查扩展文件与酒馆接口…';
    try {
        const results = [];
        const manifestResponse = await fetch(`${ASSET_PATH}/manifest.json`, { cache: 'no-store' });
        const manifest = manifestResponse.ok ? await manifestResponse.json() : null;
        results.push(['扩展清单', manifestResponse.ok && manifest?.js === 'index.js']);

        const frontendResponse = await fetch(`${ASSET_PATH}/frontend.html`, { cache: 'no-store' });
        const frontend = frontendResponse.ok ? await frontendResponse.text() : '';
        results.push(['网页建档', frontend.includes('TypeMoon') && frontend.includes('frontend-bridge.js')]);

        const cardResponse = await fetch(`${ASSET_PATH}/assets/${BUNDLED_CARD_FILE}`, { cache: 'no-store' });
        const cardBlob = cardResponse.ok ? await cardResponse.blob() : null;
        results.push(['内置角色卡', Boolean(cardBlob && cardBlob.size > 1_000_000)]);

        const latest = globalThis.SillyTavern?.getContext?.();
        results.push(['酒馆导入接口', Boolean(
            latest?.getRequestHeaders && latest?.getCharacters && latest?.selectCharacterById,
        )]);

        const failed = results.filter(([, ok]) => !ok).map(([name]) => name);
        if (failed.length) throw new Error(`未通过：${failed.join('、')}`);
        const version = manifest?.version || '未知版本';
        if (status) status.textContent = `✅ 自检通过：扩展 ${version}、网页建档、内置角色卡、酒馆接口均正常。`;
        notify(`自检通过（${version}），可以一键安装角色卡。`, 'success');
    } catch (error) {
        console.error('[TypeMoonWorld] self-check failed', error);
        if (status) status.textContent = `❌ 自检失败：${error.message || error}`;
        notify(`自检失败：${error.message || error}`, 'error');
    } finally {
        if (button) {
            button.disabled = false;
            button.textContent = originalText || '运行安装自检';
        }
    }
}

function insertIntoComposer(text) {
    const textarea = document.getElementById('send_textarea');
    if (!textarea) {
        notify('没有找到当前聊天输入框。', 'error');
        return false;
    }
    const current = String(textarea.value || '').trim();
    textarea.value = current ? `${current}\n\n${text}` : text;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    textarea.focus();
    notify('玩家档案已插入输入框。');
    return true;
}

function sendComposer() {
    const button = document.getElementById('send_but');
    if (!button || button.disabled) {
        notify('发送按钮当前不可用；档案已留在输入框中。', 'warning');
        return;
    }
    closeModal();
    window.setTimeout(() => button.click(), 60);
}

function onFrameMessage(event) {
    if (!modalFrame || event.source !== modalFrame.contentWindow || event.origin !== window.location.origin) return;
    const message = event.data;
    if (!message || message.channel !== CHANNEL) return;
    if (message.type === 'TM_PROFILE_READY') return;
    if (message.type === 'TM_PROFILE_CLOSE') return closeModal();
    if (message.type === 'TM_PROFILE_INSERT' || message.type === 'TM_PROFILE_SEND') {
        if (typeof message.text !== 'string' || !message.text.trim()) return;
        updateActiveModsFromProfile(message.text);
        if (insertIntoComposer(message.text) && message.type === 'TM_PROFILE_SEND') sendComposer();
    }
}

function installLauncher() {
    launcher = document.createElement('button');
    launcher.type = 'button';
    launcher.className = 'tm-world-button tm-world-launcher';
    launcher.textContent = '一键安装型月角色卡';
    launcher.addEventListener('click', () => active ? openModal('home') : installBundledCharacter(launcher));
    document.body.appendChild(launcher);
}

function installDelegatedActions() {
    document.addEventListener('click', event => {
        const open = event.target.closest('[data-tm-open-builder]');
        if (open) {
            event.preventDefault();
            openModal(open.dataset.tmOpenBuilder || 'home');
        }
    });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && modal?.classList.contains('tm-open')) closeModal();
    });
    window.addEventListener('message', onFrameMessage);
}

async function installSettings() {
    try {
        const html = await context.renderExtensionTemplateAsync(MODULE_PATH, 'settings');
        const host = document.getElementById('extensions_settings') || document.getElementById('extensions_settings2');
        host?.insertAdjacentHTML('beforeend', html);
    } catch (error) {
        console.error('[TypeMoonWorld] settings template failed', error);
        return;
    }

    const bindings = [
        ['tm-setting-enabled', 'enabled'],
        ['tm-setting-enforce', 'enforceFormat'],
        ['tm-setting-repair', 'repairMissing'],
    ];
    for (const [id, key] of bindings) {
        const input = document.getElementById(id);
        if (!input) continue;
        input.checked = Boolean(settings[key]);
        input.addEventListener('input', () => {
            settings[key] = input.checked;
            context.saveSettingsDebounced();
            setPromptState();
        });
    }
    document.getElementById('tm-setting-open')?.addEventListener('click', () => openModal('home'));
    document.getElementById('tm-setting-install-character')?.addEventListener('click', event => installBundledCharacter(event.currentTarget));
    document.getElementById('tm-setting-self-check')?.addEventListener('click', event => runSelfCheck(event.currentTarget));
    document.getElementById('tm-setting-repair-last')?.addEventListener('click', async () => {
        let last = -1;
        for (let index = (context.chat?.length || 0) - 1; index >= 0; index -= 1) {
            const message = context.chat[index];
            if (!message.is_user && !message.is_system) {
                last = index;
                break;
            }
        }
        if (last < 0) return notify('当前没有可检查的助手回复。', 'warning');
        const { changed, result } = guardMessage(last);
        renderMessage(last);
        if (changed) await context.saveChat();
        notify(result?.repaired ? '最后一条回复缺少结构，已补齐并保存。' : '最后一条回复格式完整。');
    });
    updateSettingsStatus();
}

function installEvents() {
    const source = context.eventSource;
    const types = context.eventTypes || context.event_types;
    source.on(types.CHAT_CHANGED, onChatChanged);
    source.on(types.MESSAGE_RECEIVED, onMessageReceived);
    if (types.MESSAGE_SENT) source.on(types.MESSAGE_SENT, onUserMessage);
    source.makeLast?.(types.CHARACTER_MESSAGE_RENDERED, onCharacterMessageRendered);
    if (!source.makeLast) source.on(types.CHARACTER_MESSAGE_RENDERED, onCharacterMessageRendered);
    if (types.MESSAGE_SWIPED) source.on(types.MESSAGE_SWIPED, onMessageChanged);
    if (types.MESSAGE_UPDATED) source.on(types.MESSAGE_UPDATED, onMessageChanged);
}

async function initialize() {
    context = globalThis.SillyTavern?.getContext?.();
    if (!context) {
        console.error('[TypeMoonWorld] SillyTavern.getContext() is unavailable');
        return;
    }
    context.extensionSettings[MODULE_NAME] ??= {};
    settings = context.extensionSettings[MODULE_NAME];
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) settings[key] ??= value;

    installLauncher();
    installDecorationObserver();
    installDelegatedActions();
    installEvents();
    await installSettings();
    setPromptState();
    window.setTimeout(() => migrateRenderedMessages().catch(error => {
        console.error('[TypeMoonWorld] initial chat migration failed', error);
    }), 250);
}

globalThis.tmWorldBeforeGeneration = async function tmWorldBeforeGeneration() {
    if (context && settings) setPromptState();
};

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialize, { once: true });
} else {
    initialize();
}

export { openModal, closeModal, guardMessage, isTargetCharacter };
