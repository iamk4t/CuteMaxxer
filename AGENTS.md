# AGENTS.md

## Live preview sync rule

After changing anything under `app/src/` or `app/ui/`:

1. Build `app/` (`npm run build` in `app/`).
2. Run the external model tests (`node --test test/external-models.test.cjs` in `app/`).
3. If an unpacked `_AiFiles/PreviewRuntime/resources/app` directory exists in the main checkout (`LocalMaxxerExternalModels`), sync the updated `app/dist` (`dist/main`) and `app/ui` (which includes compiled renderer output in `app/ui/js`, plus `styles.css` and HTML), and `app/assets` / `app/package.json` if changed, into `_AiFiles/PreviewRuntime/resources/app` so the user can immediately refresh or relaunch to see changes:
   - **Renderer / UI changes** (`app/ui/js`, `app/ui/styles.css`, HTML): visible after refresh/reload.
   - **Main / preload changes** (`app/dist/main`): require restarting the preview via its launcher (`_AiFiles/Start-CuteMaxxer.cmd`, or `_AiFiles/Start-LocalMaxxer.cmd` on older previews) so it keeps the existing profile and model settings.
4. Never overwrite `_AiFiles/UserProfile/external-models.json` or other user profile files when syncing.
