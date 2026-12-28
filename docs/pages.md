# Pages

Build command, environment và biến site cho composite action Pages (`pages/action.yml`).

## Luồng xử lý

1. **Resolve environment** (`dist/environment-resolver.mjs`): xác định runtime, package manager, toolchain (`vite-plus` nếu có dependency Vite+).
2. **Setup runtime / package manager**: PNPM, Bun, Node.js theo output của bước resolve.
3. **Setup Vite+**: khi toolchain là `vite-plus` (dùng `voidzero-dev/setup-vp`).
4. **Install dependencies**: chỉ khi dự án JS được phát hiện và không phải Vite+ (gateway `install_dependencies` trong `pages/action.yml`).
5. **Set site variables** (`dist/pages/site-variables.mjs`): `SITE`, `BASE`, `BASE_URL` từ `GITHUB_REPOSITORY` / `GITHUB_REPOSITORY_OWNER` (warning, không fail, khi thiếu).
6. **Require build command**: dự án non-JS không có `build-command` ⇒ fail closed (`exit 1`).
7. **Build site** (`dist/pages/pages/build-command.mjs`): chạy build command, validate output directory, xuất `path`.
8. **Upload site artifact** (`actions/upload-pages-artifact`).

## Ràng buộc

- Build và autofix commands chạy qua `@actions/exec` với binary name và argument array rõ ràng — không `sh -c` / `bash -c`.
- `build-command` được tách token bởi tokenizer aware quote/escape trước khi thực thi.
- `pages` không sử dụng planner/execution engine của Autofix — chỉ dùng environment resolver.
- Dự án non-JS không có `build-command` phải fail closed, không được silence-skip.

## Biến xuất

| Output                       | Nguồn                                                                                                        |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `javascript-detected`        | `steps.resolve_environment.outputs.javascript-detected`                                                      |
| `javascript-runtime`         | `steps.resolve_environment.outputs.javascript-runtime`                                                       |
| `javascript-package-manager` | `steps.resolve_environment.outputs.javascript-package-manager`                                               |
| `javascript-toolchain`       | `steps.resolve_environment.outputs.javascript-toolchain`                                                     |
| `vp-version`                 | `steps.setup_vp.outputs.version` (từ GitHub Action `voidzero-dev/setup-vp`, không phải environment-resolver) |
