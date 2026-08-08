(() => {
    'use strict';

    const CHANNEL = 'TM_WORLD_V1';
    const modState = { magus: [], servant: [] };
    let mods = [];

    document.documentElement.classList.add('tm-extension-embedded');

    function post(type, payload = {}) {
        window.parent.postMessage({ channel: CHANNEL, type, ...payload }, window.location.origin);
    }

    function getOutput(kind) {
        return document.getElementById(kind === 'magus' ? 'profile-merge' : 'servant-profile-merge');
    }

    function getBuildButton(kind) {
        return document.getElementById(kind === 'magus' ? 'build-profile' : 'build-servant-profile');
    }

    function checkedMods(kind) {
        return Array.from(document.querySelectorAll(`[data-tm-mod-kind="${kind}"] input:checked`))
            .map(input => mods[Number(input.dataset.modIndex)])
            .filter(Boolean);
    }

    function addModsToOutput(kind) {
        const output = getOutput(kind);
        if (!output) return '';
        let base = String(output.dataset.tmBaseProfile || output.textContent || '').trimEnd();
        const selected = checkedMods(kind);
        const lines = [
            '【已启用Mod】',
            selected.length ? selected.map(item => item.name).join('、') : '无',
            ...(selected.length ? selected.map(item => `- ${item.name} ${item.marker} [MOD:${item.name}]`) : ['（所有 Mod 默认关闭）']),
        ];
        const footerMatch = base.match(/\n(=+)\s*$/);
        if (footerMatch) {
            base = `${base.slice(0, footerMatch.index)}\n-------------------------------------------------\n${lines.join('\n')}\n${footerMatch[1]}`;
        } else {
            base = `${base}\n-------------------------------------------------\n${lines.join('\n')}\n=================================================`;
        }
        output.textContent = base.trim();
        return output.textContent;
    }

    function validateAge(kind) {
        if (kind !== 'magus') return true;
        const input = document.getElementById('p-age');
        const raw = input?.value.trim() || '';
        const value = Number(raw);
        const valid = !raw || (Number.isInteger(value) && value >= 18);
        input?.classList.toggle('tm-extension-invalid', !valid);
        if (!valid) {
            input.focus();
            setStatus(kind, '年龄必须为空或为 18 岁以上的整数；操作已停止。');
        }
        return valid;
    }

    function setStatus(kind, text) {
        const node = document.querySelector(`[data-tm-status="${kind}"]`);
        if (node) node.textContent = text;
    }

    function build(kind, { focusInvalid = false } = {}) {
        if (!validateAge(kind)) return '';
        const button = getBuildButton(kind);
        if (!button) return '';
        button.click();
        const text = getOutput(kind)?.textContent || '';
        if (text) setStatus(kind, '档案预览已同步；只会启用当前勾选的 Mod。');
        return text;
    }

    async function copyText(text) {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(text);
            return;
        }
        const box = document.createElement('textarea');
        box.value = text;
        box.style.cssText = 'position:fixed;left:-10000px;top:0';
        document.body.appendChild(box);
        box.select();
        const ok = document.execCommand('copy');
        box.remove();
        if (!ok) throw new Error('copy command rejected');
    }

    function action(kind, type) {
        const text = build(kind, { focusInvalid: true });
        if (!text) return;
        if (type === 'copy') {
            copyText(text)
                .then(() => setStatus(kind, '档案已复制。'))
                .catch(() => setStatus(kind, '自动复制失败；预览仍可手动选择复制。'));
            return;
        }
        post(type === 'send' ? 'TM_PROFILE_SEND' : 'TM_PROFILE_INSERT', { text, profileKind: kind });
        setStatus(kind, type === 'send' ? '已交给酒馆发送并开始对话。' : '已插入酒馆输入框。');
    }

    function createModCard(kind, section) {
        const card = document.createElement('div');
        card.className = 'card tm-extension-bridge-card';
        card.dataset.tmModKind = kind;
        const title = document.createElement('h3');
        title.className = 'card-title';
        title.textContent = 'Mod 选择（默认全部关闭）';
        const note = document.createElement('p');
        note.style.color = 'var(--text-secondary,#a8b2d1)';
        note.textContent = '点击选中才会写入唯一标记；再次点击取消，后续对话即不使用。';
        const grid = document.createElement('div');
        grid.className = 'tm-extension-mod-grid';
        mods.forEach((item, index) => {
            const label = document.createElement('label');
            label.className = 'tm-extension-mod';
            const input = document.createElement('input');
            input.type = 'checkbox';
            input.dataset.modIndex = String(index);
            const text = document.createElement('span');
            const name = document.createElement('b');
            name.textContent = item.name;
            const status = document.createElement('small');
            status.textContent = '默认关闭 · 点击切换';
            text.append(name, status);
            label.append(input, text);
            grid.appendChild(label);
        });
        card.append(title, note, grid);
        const previewCard = kind === 'magus'
            ? section.querySelector('#profile-merge')?.closest('.card')
            : section.querySelector('#servant-profile-merge')?.closest('.card');
        section.insertBefore(card, previewCard || null);
    }

    function createActions(kind) {
        const originalActions = document.getElementById(kind === 'magus' ? 'profile-actions' : 'servant-profile-actions');
        const output = getOutput(kind);
        if (!originalActions || !output) return;
        const actions = document.createElement('div');
        actions.className = 'tm-extension-actions';
        for (const [type, label] of [['copy', '复制档案'], ['insert', '插入到酒馆输入框'], ['send', '插入并开始对话']]) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = `btn${type === 'send' ? ' tm-send' : ''}`;
            button.textContent = label;
            button.addEventListener('click', () => action(kind, type));
            actions.appendChild(button);
        }
        const status = document.createElement('div');
        status.className = 'tm-extension-status';
        status.dataset.tmStatus = kind;
        originalActions.insertAdjacentElement('afterend', actions);
        actions.insertAdjacentElement('afterend', status);
    }

    function enableLivePreview(kind, section) {
        let timer = 0;
        const refresh = () => {
            window.clearTimeout(timer);
            timer = window.setTimeout(() => build(kind), 70);
        };
        const buildButton = getBuildButton(kind);
        buildButton?.addEventListener('click', () => {
            const output = getOutput(kind);
            if (!output) return;
            output.dataset.tmBaseProfile = output.textContent;
            addModsToOutput(kind);
        });
        section.addEventListener('input', refresh);
        section.addEventListener('change', refresh);
        document.querySelectorAll(kind === 'magus' ? 'input[name="entry-world"]' : 'input[name="servant-entry-world"]')
            .forEach(input => input.addEventListener('change', refresh));
        const roll = document.getElementById(kind === 'magus' ? 'roll' : 'servant-profile');
        roll?.addEventListener('click', event => {
            if (event.target.closest('#roll-grid,#servant-skill-grid,#clear-picks,#clear-servant-picks,#do-roll,#do-servant-roll')) {
                window.setTimeout(refresh, 0);
            }
        });
        build(kind);
    }

    function interceptLegacyCopy() {
        document.addEventListener('click', event => {
            const id = event.target?.id;
            if (id !== 'copy-profile' && id !== 'copy-servant-profile') return;
            event.preventDefault();
            event.stopImmediatePropagation();
            action(id === 'copy-profile' ? 'magus' : 'servant', 'copy');
        }, true);
    }

    function activateRoute() {
        const route = decodeURIComponent(location.hash.replace(/^#/, '')) || 'home';
        const button = document.querySelector(`.nav-btn[data-target="${CSS.escape(route)}"]`);
        button?.click();
    }

    async function init() {
        try {
            const response = await fetch('./mods.json', { cache: 'no-store' });
            mods = await response.json();
        } catch (error) {
            console.error('[TypeMoonWorld] failed to load mods.json', error);
            mods = [];
        }

        const age = document.getElementById('p-age');
        if (age) {
            age.type = 'number';
            age.min = '18';
            age.step = '1';
            age.placeholder = '18 岁以上；留空则采用 19';
        }

        const magusSection = document.getElementById('profile');
        const servantSection = document.getElementById('servant-profile');
        if (magusSection) {
            createModCard('magus', magusSection);
            createActions('magus');
            enableLivePreview('magus', magusSection);
        }
        if (servantSection) {
            createModCard('servant', servantSection);
            createActions('servant');
            enableLivePreview('servant', servantSection);
        }
        interceptLegacyCopy();
        activateRoute();
        window.addEventListener('hashchange', activateRoute);
        post('TM_PROFILE_READY');
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init, { once: true });
    } else {
        init();
    }
})();
