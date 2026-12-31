import * as fs from 'node:fs/promises';
import * as path from 'node:path';

const TEXT_LIMIT = 48_000;

const definitions = {
  web_search: { label: 'Search the web', kind: 'web', args: { query: 'The search query.' }, description: 'Search the web for information. The user must approve before the query is sent.' },
  read_file: { label: 'Read a workspace file', kind: 'read', args: { path: 'Path relative to the selected workspace.' }, description: 'Read a small UTF-8 text file in the selected workspace.' },
  write_file: { label: 'Create a workspace file', kind: 'edit', args: { path: 'Path relative to the selected workspace.', content: 'UTF-8 text to write.' }, description: 'Create a new text file in an existing workspace folder. Cannot overwrite files.' },
  pc_look: { label: 'Read the active window', kind: 'pc', args: {}, description: 'Read the active window title and its accessible controls. Get the current window before using other PC tools.' },
  pc_open: { label: 'Open a desktop app', kind: 'pc', args: { app: 'The name of an installed app, such as Notepad.' }, description: 'Open an installed app by name. File paths and URLs cannot be opened with this tool.' },
  pc_click: { label: 'Click a desktop control', kind: 'pc', args: { window: 'The active window title or a distinctive portion of it.', id: 'The numeric control ID from the last window observation.' }, description: 'Click one accessible control in the named window. Re-observe the window after it changes.' },
  pc_type: { label: 'Type into a desktop field', kind: 'pc', args: { window: 'The active window title or a distinctive portion of it.', id: 'The numeric input field ID from the last window observation.', text: 'Plain text to type without pressing Enter.' }, description: 'Type into one accessible field in the named window, without submitting it. Cannot type into command windows or password fields.' },
  render_animation: { label: 'Render a silent animation', kind: 'video', args: { content: 'Complete plain JavaScript with a video settings object and draw(ctx, t, W, H).' }, description: 'Render a silent MP4 using the app’s canvas animation renderer. No imports, network, audio, or filesystem access.' },
};

type ToolName = keyof typeof definitions;
export interface ExternalToolCall {
  id: string;
  name: ToolName;
  args: Record<string, string>;
  workspace?: string;
  browser?: string;
  call?: string;
}

export interface ExternalToolResult {
  ok: boolean;
  title: string;
  text: string;
}

function available(name: string, workspace: string | undefined, pc: boolean, video: boolean): boolean {
  if (pc) return name.startsWith('pc_');
  if (video) return name === 'render_animation';
  return !name.startsWith('pc_') && name !== 'render_animation' && (name === 'web_search' || !!workspace);
}

export function externalToolSpecs(workspace: string | undefined, pc = false, video = false) {
  return Object.entries(definitions).filter(([name]) => available(name, workspace, pc, video))
    .map(([name, def]) => ({
      type: 'function',
      function: {
        name, description: def.description,
        parameters: {
          type: 'object', additionalProperties: false, required: Object.keys(def.args),
          properties: Object.fromEntries(Object.entries(def.args).map(([field, description]) => [field, { type: 'string', description }])),
        },
      },
    }));
}

export function externalTool(name: string, input: string, workspace: string | undefined, pc = false, video = false) {
  if (!Object.hasOwn(definitions, name) || !available(name, workspace, pc, video)) return null;
  const tool = name as ToolName;
  const def = definitions[tool];
  let value: unknown;
  try { value = JSON.parse(input); } catch { return null; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const fields = Object.keys(def.args);
  const args = value as Record<string, unknown>;
  if (Object.keys(args).length !== fields.length || !fields.every((field) => {
    const text = args[field];
    return typeof text === 'string' && !text.includes('\0')
      && (field === 'content' ? text.length <= TEXT_LIMIT : text.trim().length > 0 && text.length <= 512);
  })) return null;
  return { name: tool, args: args as Record<string, string>, label: def.label, kind: def.kind };
}

export function desktopArgs(call: ExternalToolCall): string[] | null {
  const { name, args } = call;
  if (name === 'pc_look') return ['pc', 'look'];
  if (name === 'pc_open') {
    const app = args.app.trim();
    if (!/^[\p{L}\d][\p{L}\d -]{0,47}$/u.test(app) || /\b(terminal|powershell|shell|cmd|bash|console|run)\b/i.test(app)) return null;
    return ['pc', 'open', `app=${app}`];
  }
  if (name !== 'pc_click' && name !== 'pc_type') return null;
  const window = args.window.trim();
  if (window.length < 3 || /[\u0000-\u001f]/.test(window) || !/^[1-9]\d{0,5}$/.test(args.id)) return null;
  const action = name === 'pc_click' ? 'click' : 'type';
  return ['pc', 'look', `require=${window}`, 'then', action, `require=${window}`, `id=${args.id}`,
    ...(action === 'type' ? [`text=${args.text}`] : [])];
}

function inside(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return !!relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export async function workspaceTool(call: ExternalToolCall, signal: AbortSignal): Promise<ExternalToolResult> {
  const requested = call.args.path;
  const blocked = () => ({ ok: false, title: 'Workspace path denied', text: 'Use a relative text-file path inside the selected workspace.' });
  if (!call.workspace || !requested || path.isAbsolute(requested) || /[:*?"<>|\\]/.test(requested)
    || requested.split('/').some((part) => !part || part.startsWith('.') || /[ .]$/.test(part)
      || /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(part))) return blocked();
  const root = await fs.realpath(call.workspace);
  const target = path.resolve(root, requested);
  if (!inside(root, target)) return blocked();
  if (call.name === 'write_file') {
    const dir = await fs.realpath(path.dirname(target));
    if (dir !== root && !inside(root, dir)) return blocked();
    const file = path.join(dir, path.basename(target));
    signal.throwIfAborted();
    await fs.writeFile(file, call.args.content, { encoding: 'utf8', flag: 'wx' });
    return { ok: true, title: `Created ${requested}`, text: `Created ${requested}.` };
  }
  const file = await fs.realpath(target);
  if (!inside(root, file)) return blocked();
  signal.throwIfAborted();
  if (!(await fs.stat(file)).isFile()) return blocked();
  const handle = await fs.open(file, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > TEXT_LIMIT) return { ok: false, title: 'File not read', text: 'The file exceeds the 48 KB text limit.' };
    const bytes = Buffer.alloc(stat.size);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, bytesRead));
    if (text.includes('\0')) return blocked();
    return { ok: true, title: `Read ${requested}`, text };
  } finally {
    await handle.close();
  }
}
