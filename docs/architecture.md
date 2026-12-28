# Architecture

Tổng quan kiến trúc, dependency và luồng dữ liệu của composite actions AREA44 (Pages và Autofix).

## Luồng xử lý chính

```
Language Providers → Planner → Generic Execution Engine → Environment Resolver
```

Mỗi lớp có trách nhiệm riêng biệt và giao tiếp qua dữ liệu có cấu trúc (không qua side-effect chung).

| Lớp                          | Trách nhiệm                                                                                                                                                             | Đầu vào                                                                          | Đầu ra                                                              |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| **Environment Resolver**     | Xác định runtime, package manager (bao gồm phiên bản), toolchain và thiết lập provisioning cho mỗi hệ sinh thái (JS/Python/Rust).                                       | Tập tin repo (`package.json`, lockfile, manifest Python/Rust, input `toolchain`) | `ResolvedEnvironment` + `SetupPlan` (ghi ra GitHub Actions outputs) |
| **Language Providers**       | Phát hiện hệ sinh thái/source và cung cấp capability (dependency, format, lint, typecheck, assist, autofix). Mỗi provider sở hữu một domain (javascript, python, rust). | `ProjectContext` (đã được build từ môi trường đã resolve)                        | Danh sách `ToolAdapter`, `detect()`                                 |
| **Planner**                  | Tạo, kiểm tra và deduplicate các `ExecutionTask` từ các adapter. Xử lý xung đột task (cùng `id@cwd` nhưng khác executable/args/capability ⇒ throw).                     | `ProjectContext` + registry providers/adapters                                   | `PlannedExecution` (tasks, selectedTools, skippedTools)             |
| **Generic Execution Engine** | Thực thi tasks tuần tự, xử lý lỗi (continue-on-error), vòng đời tiến trình, timeout, cancellation.                                                                      | `ExecutionTask[]`                                                                | Kết quả từng task + aggregated errors                               |

## Pages vs Autofix

- **Chung**: cùng `src/environment-resolver.ts` (resolve môi trường), cùng `dist/` (bundled entrypoints được sinh từ `src/` qua `npm run build`), cùng nguyên tắc fail-closed.
- **Pages**: chỉ dùng phần resolve → setup (Node/pnpm/bun/Vite+) → chạy `build-command` → xuất artifact Pages. Không có planner/execution engine.
- **Autofix**: dùng phần resolve → planner → execution engine → chạy các task fix/format/lint của từng provider.

## Mối quan hệ src ↔ dist

`src/` là nguồn đúng (authoritative). `dist/` được sinh từ `src/` bằng `npm run build` (`vp pack`) và được commit vào kho. CI chạy `check-dist` để đảm bảo không có sai lệch. Không được sửa `dist/` trực tiếp.

## Nguyên tắc fail-closed

Khi dữ liệu hoặc cấu hình không hợp lệ (manifest không đọc được/parse thất bại, nhiều lockfile mâu thuẫn và không có khai báo `packageManager` rõ ràng, runtime/PM không hỗ trợ, kết hợp runtime-PM không hợp lệ), resolver **ném lỗi và dừng ngay** — không fallback ngầm sang lockfile hay npm mặc định. Xem chi tiết: [docs/environment-resolution.md](docs/environment-resolution.md).
