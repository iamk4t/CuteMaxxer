# CuteMaxxer

![CuteMaxxer — Local AI in Bubblegum Rose](assets/social/cutemaxxer-preview.png)

CuteMaxxer is a pink fork of [LocalMaxxer](https://github.com/LocalMaxxer/LocalMaxxer). Keep the LocalMaxxer workflows and choose what powers them: a built-in model, a model you run yourself, or a provider you already use in OpenCode.

**[Explore all features](FEATURES.md)** | [Install](#install) | [Use OpenCode models](#use-your-opencode-models) | [Connect a custom server](#connect-a-custom-model-server) | [Build from source](#build-from-source) | [Install with an agent](#install-with-an-agent)

## What you can do

| Workflow | How it works |
|---|---|
| **Streaming chat and vision** | Switch models in chat. Attach images with a vision-capable model. |
| **MaxxBot and workspace tools** | Run bots for one-off or scheduled tasks. Tool-capable models can read, create, and edit files, search a workspace or the web, and run commands. Choose **Ask first** or **Bypass permissions**. |
| **PC Maxxer (Text and Voice)** | On Windows, use a supported tool-capable model to interact with desktop apps by typing or speaking. |
| **Scripted video** | A supported chat model can write a canvas animation that CuteMaxxer renders to a silent MP4 on your machine. |
| **Local image and video generation** | The built-in diffusion engine generates images and video locally, independently of your selected chat model. |
| **Voice typing and narration** | Dictate a prompt with built-in Whisper or your local [Hex](https://github.com/iamk4t/CuteMaxxer#use-hex-for-voice) setup, or listen to replies using CuteMaxxer's local speech tools. |

Use the built-in model library, connect **Ollama, LM Studio, llama.cpp, vLLM**, or another OpenAI-compatible server, or use the models from your **OpenCode V2** providers. The app shows which external models support **Tools** and **Vision**.

## Use your OpenCode models

1. Start [OpenCode V2](https://opencode.ai/docs/) on this computer and connect your providers there. CuteMaxxer uses the running local OpenCode service and its existing sign-ins.
2. In CuteMaxxer, go to **Models → Local / API → Connect OpenCode**. Expand the model list to see what's available by provider. If you connect another provider later, click **Refresh models**.
3. Pick a model labeled **via OpenCode** in chat or in a MaxxBot. Use **Disconnect** in **Local / API** to remove the source from CuteMaxxer.

![CuteMaxxer’s OpenCode connection card with an example model list grouped by provider](assets/social/cutemaxxer-opencode.png)

Replies stream into CuteMaxxer. Models marked **Vision** accept image attachments. Models marked **Tools** can use MaxxBot, workspace tools, PC Maxxer (Text or Voice), and scripted video. CuteMaxxer runs those actions with its existing permission controls; scripted video still renders locally.

The selected provider receives the relevant conversation, attached images, and results from tools you allow. Free models can be selected when available in OpenCode; provider limits and billing still apply.

**Can't connect?** Check `opencode service status` and, if needed, run `opencode service start`. Use an up-to-date OpenCode V2 for the session and tool connection APIs. If the catalog is empty, connect a provider in OpenCode and refresh the list in CuteMaxxer.

## Use Hex for voice

1. Install and set up Hex locally (with whichever model, language, and Windows language-switching rules you prefer).
2. In CuteMaxxer, open **Settings -> Voice -> Voice typing** and pick **Hex**. CuteMaxxer skips downloading Whisper models and uses your Hex CLI automatically (launching Hex when needed with a loading indicator).
3. Use the **mic button** in chat for dictation (press your Hex shortcut or click the button to stop, or press `Esc` to cancel), or click the **PC Maxxer (Voice)** icon in the titlebar for hands-free voice control.

In **PC Maxxer (Voice)** mode, CuteMaxxer records locally and calls `hex transcribe` directly so Hex's own overlay icon and start/stop chimes stay out of the way while still using your currently selected Hex model and language. It keeps listening while working (so you can follow up or interrupt mid-task), waits longer on pauses (`1.4s`), keeps the CuteMaxxer window visible without minimizing, hides the pink screen glow overlay (kept for Text mode only), and opens cleanly on CuteMaxxer's current monitor on mixed-DPI setups.

## Install

Get the packages and SHA-256 files from [CuteMaxxer releases](https://github.com/iamk4t/CuteMaxxer/releases).

| Platform | Download and install |
|---|---|
| Windows 10 or 11 (64-bit) | Run `CuteMaxxer-Win64-Setup.exe` and choose an install folder. The default does not require administrator rights. A portable ZIP is also available. |
| Linux x64 | Run `sh CuteMaxxer-linux-x64.run` in the folder where you downloaded it, or extract `CuteMaxxer-linux-x64.tar.gz` and run `cutemaxxer`. Requires AVX2, glibc 2.35 or later, and Vulkan drivers for GPU inference. |
| macOS 13 or later | Open `CuteMaxxer-macos-arm64.dmg` for Apple Silicon or `CuteMaxxer-macos-x64.dmg` for Intel and drag CuteMaxxer to Applications. Ad-hoc-signed builds are not notarized; macOS may require you to approve CuteMaxxer in System Settings → Privacy & Security. |

### Terminal install

Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/iamk4t/CuteMaxxer/HEAD/install.ps1 | iex
```

Linux and macOS:

```sh
curl -fsSL https://raw.githubusercontent.com/iamk4t/CuteMaxxer/HEAD/install.sh | sh
```

### Uninstall

On Windows, use Settings → Apps. On Linux, run `sh "${XDG_DATA_HOME:-$HOME/.local/share}/CuteMaxxer/app/uninstall.sh"` (use your own path if you changed the install folder). On macOS, move **CuteMaxxer.app** to the Trash. These uninstall methods keep your chats, settings, and models.

Check the release notes for the features included in that installer. To use the version documented on this branch before a new installer is published, [build from source](#build-from-source).

## Build from source

```sh
git clone https://github.com/iamk4t/CuteMaxxer.git
cd CuteMaxxer
```

Install [Rust](https://rustup.rs/) and [Node.js](https://nodejs.org/), then run the command for your platform:

| Platform | Extra prerequisite | Build |
|---|---|---|
| Windows x64 | [Vulkan SDK](https://vulkan.lunarg.com/sdk/home#windows), [Inno Setup 6](https://jrsoftware.org/isinfo.php) | `powershell -ep bypass -file scripts\package-windows.ps1` |
| Linux x64 | `glslangValidator` or `glslang` | `bash scripts/package-linux.sh` |
| macOS | `glslangValidator` or `glslang` | `bash scripts/package-macos.sh` |

Open the build in `release/`. On Windows, pass `-NoInstaller` to build just the portable ZIP without Inno Setup. The preview has been tested on Windows. If you already use `LMX_PROFILE` or `LMX_MODELS`, keep those same values when launching to reuse your chats, models, and server settings.

### Install with an agent

Paste this into your coding agent:

> Build and launch CuteMaxxer from https://github.com/iamk4t/CuteMaxxer using the README for my platform. Check prerequisites first. Reuse my existing profile and model paths if set; otherwise launch with a separate `LMX_PROFILE`. Help me choose a built-in model, connect OpenCode, or add my custom server under **Models → Local / API**. Verify that the selected model works in chat. Preserve any existing `external-models.json`.

<a id="external-models-fork-preview"></a>

## Connect a custom model server

1. Start your model server and open **Models → Local / API** in CuteMaxxer, or choose **Add server** from the chat model picker.
2. Click **Scan local ports** to find a running server, or **Add server** to pick a preset or enter a URL such as `http://127.0.0.1:11434/v1`.
3. Click **Test**, select a model, and click **Save server**. It appears in the chat and MaxxBot model pickers without restarting.

Use **Tools** for workspace and web actions, **Vision** if the server accepts image inputs, and **Scripted Video** to render animations locally. For custom servers, **PC Maxxer** requires a loopback address and streaming tool calls. In chat and PC Maxxer (Text), choose **Ask first** or **Bypass permissions (YOLO mode)**; PC Maxxer (Voice) uses Bypass.

Hosted servers require HTTPS. If a key is required, set it in an environment variable before launching and enter only the variable name in the app. A hosted server receives the chat inputs and any tool results you send it.

**Offline?** Check that your server returns your model ID from `GET /models` under the configured base URL. Chat also needs streaming `POST /chat/completions`. To edit `external-models.json` by hand, use **Open config** and **Reload from disk**.
