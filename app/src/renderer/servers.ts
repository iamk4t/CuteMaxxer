import { ExternalEntry, ExternalModelStatus, ExternalScanHit, OpenCodeState } from './api.js';
import { h, icon } from './dom.js';

export interface ServersDeps {
  onChange(status: ExternalModelStatus[]): void;
  toast(msg: string): void;
}

const PRESETS: Array<{ label: string; name: string; baseUrl: string }> = [
  { label: 'Ollama', name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1' },
  { label: 'LM Studio', name: 'LM Studio', baseUrl: 'http://127.0.0.1:1234/v1' },
  { label: 'llama.cpp', name: 'llama.cpp', baseUrl: 'http://127.0.0.1:8080/v1' },
  { label: 'vLLM', name: 'vLLM', baseUrl: 'http://127.0.0.1:8000/v1' },
];

const CTX_OPTIONS = [8192, 16384, 32768, 65536, 131072, 262144];

function slugify(name: string, existing: Set<string>, keep?: string): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 42) || 'local-model';
  if (keep && keep === base && !existing.has(keep)) return keep;
  let id = base;
  let n = 2;
  while (existing.has(id)) {
    id = `${base.slice(0, 40)}-${n++}`;
  }
  return id;
}

function isLoopbackUrl(raw: string): boolean {
  try {
    const h = new URL(raw).hostname;
    return h === '127.0.0.1' || h === '[::1]' || h === 'localhost';
  } catch {
    return false;
  }
}

export function createServers(deps: ServersDeps): { el: HTMLElement; load(): Promise<void> } {
  const el = h('div', { class: 'srv' });
  let entries: ExternalEntry[] = [];
  let statuses: ExternalModelStatus[] = [];
  let file = '';
  let configError: string | null = null;
  let editingId: string | null = null;
  let formOpen = false;
  let formError = '';
  let probeMsg = '';
  let probeOk = false;
  let probedModels: string[] = [];
  let probing = false;
  let saving = false;
  let scanning = false;
  let scanHits: ExternalScanHit[] | null = null;
  let openCode: OpenCodeState = { enabled: false, online: false, error: null };
  let openCodeBusy = false;
  let openCodeExpanded = false;

  let draft: {
    id: string;
    name: string;
    baseUrl: string;
    model: string;
    apiKeyEnv: string;
    context: number;
    tools: boolean;
    vision: boolean;
    pc: boolean;
    video: boolean;
  } = emptyDraft();

  function emptyDraft() {
    return {
      id: '',
      name: '',
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: '',
      apiKeyEnv: '',
      context: 32768,
      tools: true,
      vision: false,
      pc: false,
      video: false,
    };
  }

  function openNew(prefill?: { name: string; baseUrl: string; model?: string; models?: string[] }) {
    editingId = null;
    formOpen = true;
    formError = '';
    probeMsg = '';
    probeOk = false;
    probedModels = prefill?.models ?? [];
    draft = {
      ...emptyDraft(),
      name: prefill?.name ?? '',
      baseUrl: prefill?.baseUrl ?? 'http://127.0.0.1:11434/v1',
      model: prefill?.model ?? '',
    };
    if (prefill?.models?.length) {
      probeOk = true;
      probeMsg = `Found ${prefill.models.length} model${prefill.models.length === 1 ? '' : 's'}.`;
    }
    render();
  }

  function openEdit(entry: ExternalEntry) {
    editingId = entry.id;
    formOpen = true;
    formError = '';
    probeMsg = '';
    probeOk = false;
    probedModels = [];
    draft = {
      id: entry.id,
      name: entry.name,
      baseUrl: entry.baseUrl,
      model: entry.model ?? '',
      apiKeyEnv: entry.apiKeyEnv ?? '',
      context: entry.context,
      tools: entry.tools,
      vision: entry.vision,
      pc: entry.pc,
      video: entry.video,
    };
    render();
  }

  async function load(reload = false) {
    const cfg = reload
      ? await window.lmx.externalReload?.().catch(() => null)
      : await window.lmx.externalConfig?.().catch(() => null);
    if (!cfg) {
      render();
      return;
    }
    file = cfg.file;
    configError = cfg.error;
    entries = cfg.entries;
    openCode = cfg.openCode ?? openCode;
    statuses = cfg.status ?? (await window.lmx.externalModels?.().catch(() => []) ?? []);
    deps.onChange(statuses);
    render();
  }

  async function refreshStatus() {
    statuses = await window.lmx.externalModels?.().catch(() => []) ?? [];
    deps.onChange(statuses);
    render();
  }

  async function changeOpenCode(action: 'connect' | 'refresh' | 'disconnect') {
    if (openCodeBusy) return;
    openCodeBusy = true;
    render();
    try {
      const result = await window.lmx.openCodeModels?.(action);
      if (!result) throw new Error();
      openCode = result.openCode;
      statuses = result.status;
      deps.onChange(statuses);
    } catch {
      openCode = { ...openCode, error: 'Could not update the OpenCode connection.' };
    } finally {
      openCodeBusy = false;
      render();
    }
  }

  function renderOpenCode() {
    const models = statuses.filter((m) => m.source === 'opencode');
    const groups = new Map<string, ExternalModelStatus[]>();
    for (const model of models) {
      const provider = model.provider ?? 'OpenCode';
      const list = groups.get(provider) ?? [];
      list.push(model);
      groups.set(provider, list);
    }
    return h('section', { class: 'card srv-form srv-opencode', 'aria-label': 'OpenCode model source' },
      h('div', { class: 'srv-form-head' },
        h('div', { class: 'srv-oc-title' }, icon('bolt', 20), h('h3', null, 'OpenCode'),
          h('span', { class: `srv-badge ${openCode.online ? 'on' : ''}` },
            openCode.enabled ? openCode.online ? 'Connected' : 'Offline' : 'Not connected')),
        h('span', { class: 'srv-badge' }, 'Model source'),
      ),
      h('p', { class: 'srv-oc-copy' }, 'Use providers you’ve connected in OpenCode for streaming chat and, on supported models, vision, MaxxBot, PC Maxxer, and scripted video. OpenCode sends the inputs to the selected provider.'),
      h('div', { class: 'srv-bar' },
        h('button', { class: 'btn btn-primary btn-sm', type: 'button', disabled: openCodeBusy,
          onclick: () => void changeOpenCode(openCode.enabled ? 'refresh' : 'connect') },
        icon(openCode.enabled ? 'refresh' : 'plus', 14), openCode.enabled ? 'Refresh models' : 'Connect OpenCode'),
        openCode.enabled ? h('button', { class: 'btn btn-sm', type: 'button', disabled: openCodeBusy, onclick: () => void changeOpenCode('disconnect') }, 'Disconnect') : null,
        openCodeBusy ? h('span', { class: 'set-muted', role: 'status' }, 'Checking OpenCode…') : null,
      ),
      openCode.error ? h('div', { class: 'srv-msg err', role: 'status' }, openCode.error) : null,
      openCode.enabled && openCode.online && !models.length
        ? h('div', { class: 'srv-msg', role: 'status' }, 'No chat models found. Connect a provider in OpenCode, then refresh models.') : null,
      models.length ? h('details', { class: 'srv-oc-models', open: openCodeExpanded,
        ontoggle: (event: Event) => { openCodeExpanded = (event.currentTarget as HTMLDetailsElement).open; } },
      h('summary', null, `${models.length} chat ${models.length === 1 ? 'model' : 'models'} · ${groups.size} ${groups.size === 1 ? 'provider' : 'providers'}`),
      h('div', { class: 'srv-oc-groups' }, ...Array.from(groups, ([provider, list]) =>
        h('div', null, h('b', null, provider), h('ul', null, ...list.map((m) => h('li', null,
          [m.name, m.tools ? 'Tools' : null, m.vision ? 'Vision' : null].filter(Boolean).join(' · ')))))))) : null,
    );
  }

  async function runProbe() {
    if (probing) return;
    probing = true;
    probeMsg = '';
    formError = '';
    render();
    try {
      const res = await window.lmx.externalProbe?.(draft.baseUrl, draft.apiKeyEnv || undefined);
      if (!res) {
        probeOk = false;
        probeMsg = 'Could not test the connection.';
      } else if (res.ok) {
        probeOk = true;
        draft.baseUrl = res.baseUrl;
        probedModels = res.models;
        if (!draft.model && res.models[0]) draft.model = res.models[0];
        if (!draft.name && res.models[0]) draft.name = res.models[0].split(/[/:]/).pop() ?? res.models[0];
        if (!res.local && draft.pc) draft.pc = false;
        probeMsg = res.models.length
          ? `Connected · found ${res.models.length} model${res.models.length === 1 ? '' : 's'}.`
          : 'Connected, but the server returned no model IDs.';
      } else {
        probeOk = false;
        probedModels = [];
        probeMsg = res.error;
      }
    } finally {
      probing = false;
      render();
    }
  }

  async function runScan() {
    if (scanning) return;
    scanning = true;
    scanHits = null;
    render();
    try {
      scanHits = await window.lmx.externalScan?.() ?? [];
    } finally {
      scanning = false;
      render();
    }
  }

  async function saveForm() {
    if (saving) return;
    formError = '';
    const name = draft.name.trim();
    const baseUrl = draft.baseUrl.trim().replace(/\/+$/, '');
    if (!name) {
      formError = 'Enter a display name.';
      render();
      return;
    }
    if (!baseUrl) {
      formError = 'Enter a server base URL.';
      render();
      return;
    }
    const existingIds = new Set(entries.filter((e) => e.id !== editingId).map((e) => e.id));
    const id = editingId ?? slugify(name, existingIds);
    const local = isLoopbackUrl(baseUrl);
    const pc = local ? draft.pc : false;
    const tools = draft.tools || pc || draft.video;
    const next: ExternalEntry = {
      id,
      name,
      baseUrl,
      ...(draft.model.trim() ? { model: draft.model.trim() } : {}),
      ...(draft.apiKeyEnv.trim() ? { apiKeyEnv: draft.apiKeyEnv.trim() } : {}),
      context: draft.context,
      tools,
      vision: draft.vision,
      pc,
      video: draft.video,
    };
    const list = editingId
      ? entries.map((e) => (e.id === editingId ? next : e))
      : [...entries, next];
    saving = true;
    render();
    try {
      const res = await window.lmx.externalSave?.(list);
      if (!res || !res.ok) {
        formError = res && 'error' in res ? res.error : 'Could not save server configuration.';
        return;
      }
      entries = res.entries;
      file = res.file;
      statuses = res.status;
      configError = null;
      formOpen = false;
      editingId = null;
      deps.onChange(statuses);
      deps.toast(`${name} saved.`);
    } finally {
      saving = false;
      render();
    }
  }

  async function removeEntry(entry: ExternalEntry) {
    const list = entries.filter((e) => e.id !== entry.id);
    const res = await window.lmx.externalSave?.(list);
    if (!res || !res.ok) {
      deps.toast(res && 'error' in res ? res.error : 'Could not remove server.');
      return;
    }
    entries = res.entries;
    statuses = res.status;
    deps.onChange(statuses);
    deps.toast(`${entry.name} removed.`);
    render();
  }

  function renderForm(): HTMLElement {
    const local = isLoopbackUrl(draft.baseUrl);
    const nameInput = h('input', {
      class: 'srv-input', type: 'text', placeholder: 'e.g. Ollama Qwen', value: draft.name, spellcheck: 'false',
      oninput: (e: Event) => { draft.name = (e.target as HTMLInputElement).value; },
    }) as HTMLInputElement;
    const urlInput = h('input', {
      class: 'srv-input', type: 'text', placeholder: 'http://127.0.0.1:11434/v1', value: draft.baseUrl, spellcheck: 'false',
      oninput: (e: Event) => { draft.baseUrl = (e.target as HTMLInputElement).value; },
    }) as HTMLInputElement;
    const modelInput = probedModels.length
      ? h('select', {
          class: 'srv-input',
          onchange: (e: Event) => { draft.model = (e.target as HTMLSelectElement).value; },
        },
          h('option', { value: '', selected: draft.model === '' }, 'First model returned by server'),
          ...probedModels.map((id) => h('option', { value: id, selected: draft.model === id }, id)),
        )
      : h('input', {
          class: 'srv-input', type: 'text', placeholder: 'Optional — leave blank for server’s first model', value: draft.model, spellcheck: 'false',
          oninput: (e: Event) => { draft.model = (e.target as HTMLInputElement).value; },
        });
    const ctxSelect = h('select', {
      class: 'srv-input',
      onchange: (e: Event) => { draft.context = Number((e.target as HTMLSelectElement).value); },
    }, ...CTX_OPTIONS.map((c) => h('option', { value: String(c), selected: draft.context === c }, `${Math.round(c / 1024)}K (${c.toLocaleString()})`)));
    const keyInput = h('input', {
      class: 'srv-input', type: 'text', placeholder: 'Optional, e.g. OPENAI_API_KEY (env var name only)', value: draft.apiKeyEnv, spellcheck: 'false',
      oninput: (e: Event) => { draft.apiKeyEnv = (e.target as HTMLInputElement).value; },
    });

    const toggle = (label: string, sub: string, on: boolean, disabled: boolean, set: (v: boolean) => void) =>
      h('label', { class: `srv-toggle ${disabled ? 'dim' : ''}` },
        h('span', { class: 'srv-toggle-text' }, h('b', null, label), h('span', null, sub)),
        h('button', {
          class: `switch ${on ? 'on' : ''}`, role: 'switch', 'aria-checked': String(on), type: 'button', disabled,
          onclick: () => { set(!on); render(); },
        }, h('span', { class: 'knob' })),
      );

    return h('div', { class: 'card srv-form' },
      h('div', { class: 'srv-form-head' },
        h('h3', null, editingId ? 'Edit model server' : 'Add model server'),
        h('div', { class: 'srv-presets' },
          ...PRESETS.map((p) => h('button', {
            class: 'srv-chip', type: 'button',
            onclick: () => {
              draft.name = draft.name || p.name;
              draft.baseUrl = p.baseUrl;
              probeMsg = '';
              probedModels = [];
              render();
            },
          }, p.label)),
        ),
      ),
      h('div', { class: 'srv-grid' },
        h('label', { class: 'srv-field' }, h('span', null, 'Server URL'),
          h('div', { class: 'srv-url-row' },
            urlInput,
            h('button', { class: 'btn btn-sm', type: 'button', disabled: probing, onclick: () => void runProbe() },
              probing ? 'Testing…' : 'Test'),
          ),
        ),
        h('label', { class: 'srv-field' }, h('span', null, 'Display name'), nameInput),
        h('label', { class: 'srv-field' }, h('span', null, 'Model ID'), modelInput),
        h('label', { class: 'srv-field' }, h('span', null, 'Context size'), ctxSelect),
        h('label', { class: 'srv-field srv-span' }, h('span', null, 'API key environment variable'), keyInput),
      ),
      probeMsg ? h('div', { class: `srv-msg ${probeOk ? 'ok' : 'err'}` }, probeMsg) : null,
      h('div', { class: 'srv-toggles' },
        toggle('Tools', 'Allow file, shell, and web tools with approval', draft.tools || draft.pc || draft.video, draft.pc || draft.video, (v) => { draft.tools = v; }),
        toggle('Vision', 'Send attached images to this server', draft.vision, false, (v) => { draft.vision = v; }),
        toggle('PC Maxxer', 'Loopback servers only (turns on Tools)', draft.pc && local, !local, (v) => { draft.pc = v; if (v) draft.tools = true; }),
        toggle('Scripted Video', 'Allow canvas animation rendering (turns on Tools)', draft.video, false, (v) => { draft.video = v; if (v) draft.tools = true; }),
      ),
      formError ? h('div', { class: 'srv-msg err' }, formError) : null,
      h('div', { class: 'srv-form-acts' },
        h('button', { class: 'btn btn-primary btn-sm', type: 'button', disabled: saving, onclick: () => void saveForm() }, saving ? 'Saving…' : 'Save server'),
        h('button', { class: 'btn btn-sm', type: 'button', onclick: () => { formOpen = false; editingId = null; formError = ''; render(); } }, 'Cancel'),
      ),
    );
  }

  function render() {
    const statusById = new Map(statuses.map((s) => [s.id, s]));
    const rows = entries.map((entry) => {
      const st = statusById.get(`external:${entry.id}`);
      const online = !!st?.online;
      const caps = [
        'Text',
        entry.tools ? 'Tools' : null,
        entry.vision ? 'Vision' : null,
        entry.pc ? 'PC Maxxer' : null,
        entry.video ? 'Video' : null,
      ].filter(Boolean).join(' · ');
      return h('div', { class: 'card tier-row srv-row' },
        icon('globe', 22),
        h('div', { class: 'tier-main' },
          h('div', { class: 'tier-name' },
            h('span', null, entry.name),
            h('span', { class: `srv-badge ${online ? 'on' : ''}` }, online ? 'Online' : 'Offline'),
            h('span', { class: 'tier-ver' }, `${Math.round(entry.context / 1024)}K`),
          ),
          h('div', { class: 'srv-sub' }, `${entry.baseUrl}${entry.model ? ` · ${entry.model}` : ''} · ${caps}`),
        ),
        h('div', { class: 'row-acts' },
          h('button', { class: 'icon-btn sm2', type: 'button', title: 'Edit server', 'aria-label': `Edit ${entry.name}`, onclick: () => openEdit(entry) }, icon('edit', 15)),
          h('button', { class: 'icon-btn sm2', type: 'button', title: 'Remove server', 'aria-label': `Remove ${entry.name}`, onclick: () => void removeEntry(entry) }, icon('trash', 15)),
        ),
      );
    });

    const scanBlock = scanHits === null ? null : scanHits.length === 0
      ? h('div', { class: 'srv-msg' }, 'No running servers found on default ports (Ollama :11434, LM Studio :1234, llama.cpp :8080, vLLM :8000).')
      : h('div', { class: 'srv-scan' },
          h('div', { class: 'm-group' }, 'Detected on this PC'),
          ...scanHits.map((hit) => h('div', { class: 'card tier-row srv-row' },
            icon('bolt', 20),
            h('div', { class: 'tier-main' },
              h('div', { class: 'tier-name' }, h('span', null, hit.label), h('span', { class: 'srv-badge on' }, 'Found')),
              h('div', { class: 'srv-sub' }, `${hit.baseUrl} · ${hit.models.length} model${hit.models.length === 1 ? '' : 's'}`),
            ),
            h('button', {
              class: 'btn btn-primary btn-sm', type: 'button',
              onclick: () => openNew({ name: hit.label, baseUrl: hit.baseUrl, model: hit.models[0], models: hit.models }),
            }, 'Use'),
          )),
        );

    el.replaceChildren(...[
      h('p', { class: 'set-lead' }, 'Connect OpenCode or add Ollama, LM Studio, llama.cpp, vLLM, or another OpenAI-compatible server.'),
      renderOpenCode(),
      configError ? h('div', { class: 'srv-msg err' }, `Config error in external-models.json: ${configError}`) : null,
      h('div', { class: 'srv-bar' },
        h('button', { class: 'btn btn-primary btn-sm', type: 'button', onclick: () => openNew() }, icon('plus', 14), 'Add server'),
        h('button', { class: 'btn btn-sm', type: 'button', disabled: scanning, onclick: () => void runScan() }, icon('search', 14), scanning ? 'Scanning…' : 'Scan local ports'),
        h('button', { class: 'btn btn-sm', type: 'button', onclick: () => void refreshStatus() }, icon('refresh', 14), 'Refresh'),
      ),
      scanBlock,
      formOpen ? renderForm() : null,
      entries.length
        ? h('div', { class: 'srv-list' }, h('div', { class: 'm-group' }, 'Configured servers'), ...rows)
        : !formOpen
          ? h('div', { class: 'ex-none' },
              h('b', null, 'No external servers configured yet'),
              h('span', { class: 'set-muted' }, 'Click Add server or Scan local ports to connect a local model server.'),
            )
          : null,
      h('div', { class: 'srv-foot' },
        file ? h('span', { class: 'srv-path', title: file }, file) : null,
        h('div', { class: 'srv-foot-acts' },
          h('button', { class: 'btn btn-sm', type: 'button', onclick: () => void load(true) }, 'Reload from disk'),
          h('button', { class: 'btn btn-sm', type: 'button', onclick: () => void window.lmx.externalReveal?.() }, icon('folder', 14), 'Open config'),
        ),
      ),
    ].filter((node): node is HTMLElement => node !== null));
  }

  render();
  return { el, load: () => load(false) };
}
