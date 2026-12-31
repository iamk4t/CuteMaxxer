import * as fs from 'node:fs/promises';
import * as path from 'node:path';

const TEXT_LIMIT = 48_000;

const definitions = {
  web_search: { label: 'Search the web', kind: 'web', args: { query: 'The search query.' }, description: 'Search the web for information. The user must approve before the query is sent.' },
  list_directory: { label: 'List a workspace folder', kind: 'read', args: { path: 'Relative folder path inside the workspace, or "." for the workspace root.' }, description: 'List files and subfolders in the selected workspace.' },
  read_file: { label: 'Read a workspace file', kind: 'read', args: { path: 'Path relative to the selected workspace.' }, description: 'Read a small UTF-8 text file in the selected workspace.' },
  write_file: { label: 'Create a workspace file', kind: 'edit', args: { path: 'Path relative to the selected workspace.', content: 'UTF-8 text to write.' }, description: 'Create a new text file in an existing workspace folder. Cannot overwrite files.' },
  edit_file: { label: 'Edit a workspace file', kind: 'edit', args: { path: 'Path relative to the selected workspace.', old_string: 'Exact existing text to replace.', new_string: 'Replacement text.' }, description: 'Replace an exact text snippet inside an existing workspace file.' },
  search_files: { label: 'Find workspace files', kind: 'read', args: { pattern: 'Filename or glob pattern to search for.' }, description: 'Find files in the selected workspace matching a pattern.' },
  grep: { label: 'Search inside files', kind: 'read', args: { pattern: 'Text or regex pattern to search for.', path: 'Relative folder or file path, or "." for the whole workspace.' }, description: 'Search for text inside files in the selected workspace.' },
  run_shell_command: { label: 'Run a shell command', kind: 'shell', args: { command: 'The command to run in the selected workspace.' }, description: 'Run a shell command inside the selected workspace folder. The user must approve the exact command first.' },
  pc_look: { label: 'Read the active window', kind: 'pc', args: {}, description: 'Read the active window title and its accessible controls. Get the current window before using other PC tools.' },
  pc_find: { label: 'Find a desktop control', kind: 'pc', args: { text: 'Words to search for in the active window controls.' }, description: 'Search the active window for controls matching the given text.' },
  pc_open: { label: 'Open a desktop app or site', kind: 'pc', args: { app: 'The name of an installed app (such as Notepad) or an https URL.' }, description: 'Open an installed app by name or a website URL.' },
  pc_click: { label: 'Click a desktop control', kind: 'pc', args: { window: 'The active window title or a distinctive portion of it.', id: 'The numeric control ID from the last window observation.' }, description: 'Click one accessible control in the named window. Re-observe the window after it changes.' },
  pc_double_click: { label: 'Double-click a desktop control', kind: 'pc', args: { window: 'The active window title or a distinctive portion of it.', id: 'The numeric control ID from the last window observation.' }, description: 'Double-click one accessible control in the named window.' },
  pc_right_click: { label: 'Right-click a desktop control', kind: 'pc', args: { window: 'The active window title or a distinctive portion of it.', id: 'The numeric control ID from the last window observation.' }, description: 'Right-click one accessible control in the named window.' },
  pc_type: { label: 'Type into a desktop field', kind: 'pc', args: { window: 'The active window title or a distinctive portion of it.', id: 'The numeric input field ID from the last window observation.', text: 'Plain text to type without pressing Enter.' }, description: 'Type into one accessible field in the named window, without submitting it. Cannot type into command windows or password fields.' },
  pc_type_enter: { label: 'Type and press Enter', kind: 'pc', args: { window: 'The active window title or a distinctive portion of it.', id: 'The numeric input field ID from the last window observation.', text: 'Plain text to type before pressing Enter.' }, description: 'Type into one accessible field in the named window and press Enter.' },
  pc_key: { label: 'Press a keyboard shortcut', kind: 'pc', args: { window: 'The active window title or a distinctive portion of it.', keys: 'Key or shortcut such as enter, escape, ctrl+s, or ctrl+l.' }, description: 'Press a key or keyboard shortcut in the named window.' },
  pc_scroll: { label: 'Scroll the active window', kind: 'pc', args: { window: 'The active window title or a distinctive portion of it.', amount: 'Integer scroll steps from -30 (up) to 30 (down).' }, description: 'Scroll the named window up or down.' },
  pc_drag: { label: 'Drag between controls', kind: 'pc', args: { window: 'The active window title or a distinctive portion of it.', id: 'Starting numeric control ID.', to_id: 'Destination numeric control ID.' }, description: 'Drag from one accessible control to another in the named window.' },
  pc_move: { label: 'Move the pointer', kind: 'pc', args: { window: 'The active window title or a distinctive portion of it.', id: 'The numeric control ID to hover.' }, description: 'Move the pointer to one accessible control in the named window.' },
  pc_focus: { label: 'Switch to a window', kind: 'pc', args: { window: 'The title of the open window to bring to the front.' }, description: 'Switch focus to an already-open window.' },
  pc_close: { label: 'Close a window', kind: 'pc', args: { window: 'The title of the open window to close.' }, description: 'Close the named window.' },
  pc_wait: { label: 'Wait briefly', kind: 'pc', args: { ms: 'Milliseconds to wait, from 50 to 8000.' }, description: 'Wait for a window or animation to settle.' },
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
    const large = field === 'content' || field === 'old_string' || field === 'new_string' || field === 'command';
    const allowEmpty = field === 'new_string';
    return typeof text === 'string' && !text.includes('\0')
      && (allowEmpty || text.trim().length > 0)
      && (large ? text.length <= TEXT_LIMIT : text.length <= 512);
  })) return null;
  return { name: tool, args: args as Record<string, string>, label: def.label, kind: def.kind };
}

export function desktopArgs(call: ExternalToolCall): string[] | null {
  const { name, args } = call;
  if (name === 'pc_look') return ['pc', 'look'];
  if (name === 'pc_find') {
    const text = args.text.trim();
    if (!text || /[\u0000-\u001f]/.test(text)) return null;
    return ['pc', 'look', `text=${text}`];
  }
  if (name === 'pc_wait') {
    if (!/^\d{2,4}$/.test(args.ms)) return null;
    const ms = Math.max(50, Math.min(8000, Number(args.ms)));
    return ['pc', 'wait', `ms=${ms}`];
  }
  if (name === 'pc_open') {
    const app = args.app.trim();
    if (/^https?:\/\/\S+$/i.test(app)) {
      if (/[\u0000-\u001f]/.test(app)) return null;
      return ['pc', 'open', `app=${app}`];
    }
    if (!/^[\p{L}\d][\p{L}\d -]{0,47}$/u.test(app) || /\b(terminal|powershell|shell|cmd|bash|console|run)\b/i.test(app)) return null;
    return ['pc', 'open', `app=${app}`];
  }
  const window = (args.window ?? '').trim();
  if (name === 'pc_focus') {
    if (window.length < 2 || /[\u0000-\u001f]/.test(window)) return null;
    return ['pc', 'focus', `window=${window}`];
  }
  if (name === 'pc_close') {
    if (window.length < 2 || /[\u0000-\u001f]/.test(window)) return null;
    return ['pc', 'close', `window=${window}`];
  }
  if (window.length < 2 || /[\u0000-\u001f]/.test(window)) return null;
  if (name === 'pc_key') {
    const keys = args.keys.trim();
    if (!keys || keys.length > 64 || /[\u0000-\u001f]/.test(keys)) return null;
    return ['pc', 'look', `require=${window}`, 'then', 'key', `require=${window}`, `keys=${keys}`];
  }
  if (name === 'pc_scroll') {
    if (!/^-?\d{1,2}$/.test(args.amount)) return null;
    const amount = Math.max(-30, Math.min(30, Number(args.amount)));
    return ['pc', 'look', `require=${window}`, 'then', 'scroll', `require=${window}`, `amount=${amount}`];
  }
  if (!/^[1-9]\d{0,5}$/.test(args.id ?? '')) return null;
  if (name === 'pc_click' || name === 'pc_double_click' || name === 'pc_right_click' || name === 'pc_move') {
    const action = name.slice(3);
    return ['pc', 'look', `require=${window}`, 'then', action, `require=${window}`, `id=${args.id}`];
  }
  if (name === 'pc_drag') {
    if (!/^[1-9]\d{0,5}$/.test(args.to_id ?? '')) return null;
    return ['pc', 'look', `require=${window}`, 'then', 'drag', `require=${window}`, `id=${args.id}`, `to_id=${args.to_id}`];
  }
  if (name === 'pc_type' || name === 'pc_type_enter') {
    return ['pc', 'look', `require=${window}`, 'then', 'type', `require=${window}`, `id=${args.id}`,
      `text=${args.text}`, ...(name === 'pc_type_enter' ? ['enter=true'] : [])];
  }
  return null;
}

export const ENGINE_WORKSPACE_TOOLS = new Set([
  'list_directory', 'edit_file', 'search_files', 'grep', 'run_shell_command',
]);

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
