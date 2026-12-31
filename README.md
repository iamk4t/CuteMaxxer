# CuteMaxxer

![CuteMaxxer — Local AI in Bubblegum Rose](assets/social/cutemaxxer-preview.png)

CuteMaxxer is a pink fork of [LocalMaxxer](https://github.com/LocalMaxxer/LocalMaxxer). Chat with providers you use in OpenCode, or connect Ollama, LM Studio, llama.cpp, vLLM, and other OpenAI-compatible servers for chat, MaxxBot, vision, PC Maxxer, and scripted video.

**[Explore all features →](FEATURES.md)** · [Install](#install) · [Use OpenCode models](#use-your-opencode-models) · [Build from source](#build-from-source) · [Install with an agent](#install-with-an-agent) · [Connect an API server](#external-models-fork-preview)

## Use your OpenCode models

1. Start [OpenCode V2](https://opencode.ai/docs/) on this computer and connect your providers there. CuteMaxxer uses the running local OpenCode service and its existing sign-ins.
2. In CuteMaxxer, go to **Models → Local / API → Connect OpenCode**. Expand the model list to see what's available by provider. If you connect another provider later, click **Refresh models**.
3. Open the chat model picker and select a model labeled **via OpenCode**. Use **Disconnect** in **Local / API** to remove the source from CuteMaxxer.

![CuteMaxxer’s OpenCode connection card with an example model list grouped by provider](assets/social/cutemaxxer-opencode.png)

OpenCode support is a **text chat preview**. Each reply appears when it is complete. Image attachments, MaxxBot tools, PC Maxxer, and scripted video are unavailable through this connection. The selected provider receives your message and the relevant conversation history through OpenCode; OpenCode plan limits and provider billing apply.

**Can't connect?** Check `opencode service status` and, if needed, run `opencode service start`. Update OpenCode V2 if the model or text generation API is unavailable. If the catalog is empty, connect a provider in OpenCode and refresh the list in CuteMaxxer.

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

> Build and launch CuteMaxxer from https://github.com/iamk4t/CuteMaxxer using the README for my platform. Check prerequisites first. Reuse my existing profile and model paths if set; otherwise launch with a separate `LMX_PROFILE`. Help me connect my server under **Models → Local / API** and verify it shows **Online**. Preserve any existing `external-models.json`.

## External models (fork preview)

1. Start your model server and open **Models → Local / API** in CuteMaxxer, or choose **Add server** from the chat model picker.
2. Click **Scan local ports** to find a running server, or **Add server** to pick a preset or enter a URL such as `http://127.0.0.1:11434/v1`.
3. Click **Test**, select a model, and click **Save server**. It appears in the chat and MaxxBot model pickers without restarting.

Use **Tools** for workspace and web actions. In chat and PC Maxxer (Text), the toolbar permissions menu lets you choose **Ask first** or **Bypass permissions (YOLO mode)**. Bypass skips tool approvals; PC Maxxer (Voice) uses Bypass. PC Maxxer requires a loopback server and streaming tool calls. Enable **Vision** only if the server accepts image inputs.

Hosted servers require HTTPS. If a key is required, set it in an environment variable before launching and enter only the variable name in the app. A hosted server receives the chat inputs and any tool results you send it.

**Offline?** Check that your server returns your model ID from `GET /models` under the configured base URL. Chat also needs streaming `POST /chat/completions`. To edit `external-models.json` by hand, use **Open config** and **Reload from disk**.
