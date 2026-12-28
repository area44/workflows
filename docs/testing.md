# Testing

Kiến trúc test, ranh giới test và yêu cầu regression cho kho AREA44.

## Năm tầng test

| Tầng        | Thư mục              | Mục đích                                                                                                                         |
| ----------- | -------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Contract    | `tests/contract/`    | Công khai API trong `action.yml` (inputs/outputs, environment detection, error behavior). Chạy trên `dist/` artifacts đã commit. |
| Unit        | `tests/unit/`        | Test module riêng lẻ (environment resolvers, classification, planning, execution, providers, pages). Chạy trên `src/`.           |
| Integration | `tests/integration/` | Test chống dự án consumer sinh ra (JavaScript, Python, Rust, mixed, module integration).                                         |
| E2E         | `tests/e2e/`         | Gọi thực tế các composite action qua `dist/` (Pages, Autofix).                                                                   |
| Security    | `tests/security/`    | Manifest bị hỏng, lệnh không an toàn, path traversal, tích khóa, script chưa xác minh, cách ly provider.                         |

Shared scenario factory: `tests/support/scenario.ts` bao bọc `tests/support/consumer-project.ts` làm nguồn đơn nhất.

## Ranh giới test

- Contract tests chạy trên `dist/` — sau khi `src/` thay đổi, phải `npm run build` trước khi chạy contract/e2e.
- Unit tests chạy trực tiếp trên `src/` (không cần build dist).
- Security tests chạy trực tiếp trên `src/` modules.

## Yêu cầu regression

Mọi thay đổi behavior công khai đã dokument hóa phải có test couverture:

- Thay đổi environment resolver ⇒ thêm/cập nhật test trong `tests/unit/environment-resolvers/` và `tests/security/manifests/` (nếu liên quan manifest).
- Thay đổi planner ⇒ thêm/cập nhật test trong `tests/unit/planning/`.
- Thay đổi public API/action.yml ⇒ cập nhật test trong `tests/contract/inputs-outputs/`.
- Thay đổi quy xử lý lockfile/manifest ⇒ cập nhật test trong `tests/security/`.

Không khôi phục test cũ đã quyết định loại bỏ; không thêm test matrix Windows/macOS (môi trường chạy chính là Linux).
