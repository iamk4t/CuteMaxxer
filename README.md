# CuteMaxxer

![CuteMaxxer — Local AI in Bubblegum Rose](assets/social/cutemaxxer-preview.png)

CuteMaxxer is a pink fork of [LocalMaxxer](https://github.com/LocalMaxxer/LocalMaxxer). Use Ollama, LM Studio, llama.cpp, vLLM, or another OpenAI-compatible server for chat, MaxxBot, vision, PC Maxxer, and scripted video.

**[Explore all features →](FEATURES.md)** · [Build from source](#build-from-source) · [Install with an agent](#install-with-an-agent) · [Connect a model](#external-models-fork-preview)

## Build from source

```sh
git clone https://github.com/iamk4t/CuteMaxxer.git
cd CuteMaxxer
```

Install [Rust](https://rustup.rs/) and [Node.js](https://nodejs.org/), then run the command for your platform:

| Platform | Extra prerequisite | Build |
|---|---|---|
| Windows x64 | [Vulkan SDK](https://vulkan.lunarg.com/sdk/home#windows) | `powershell -ep bypass -file scripts\package-windows.ps1 -NoInstaller` |
| Linux x64 | `glslangValidator` or `glslang` | `bash scripts/package-linux.sh` |
| macOS | `glslangValidator` or `glslang` | `bash scripts/package-macos.sh` |

Open the build in `release/`. The preview has been tested on Windows. If you already use `LMX_PROFILE` or `LMX_MODELS`, keep those same values when launching to reuse your chats, models, and server settings.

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
