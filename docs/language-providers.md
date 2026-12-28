# Language Providers

Quy tắc detect language, capability và provider contract cho composite action Autofix.

## Provider contract

Mỗi provider triển khai giao diện `LanguageProvider`:

- `id`: mã domain duy nhất (`javascript`, `python`, `rust`).
- `name`: tên hiển thị.
- `executionOrder`: thứ tự thực thi (ascending, mặc định 0), riêng biệt so với thứ tự đăng ký (registration order drives plan/task order).
- `detect(context)`: trả về `boolean` — provider có xử lý dự án này không.
- `getAdapters(context)`: trả về danh sách `ToolAdapter` (theo thứ tự ưu tiên).
- `run?(context, tasks, engine)`: tùy chọn, provider sở hữu vòng đời setup và thực thi (JavaScript provider triển khai để cài dependencies rồi chạy task).

## Phát hiện và cung cấp capability

Provider phát hiện dự án qua các cờ đã được tính trước trong `ProjectContext` (không 재-probe filesystem nhiều lần):

- JavaScript: `context.javascript.env.hasPackageJson` / `hasSource`.
- Python: `context.python.hasProject` / `hasSource`.
- Rust: `context.rust.hasProject` / `hasSource`.

Mỗi capability là một trong: `lint`, `format`, `typecheck`, `assist`, `autofix`, `dependency`.

Trạng thái capability (`LanguageCapabilities`) được tính độc lập theo mỗi phép toán:

- `dependency`: duy trì dependencies.
- `format`: định dạng mã.
- `lint`: kiểm tra mã.

Một dự án hoàn chỉnh **không** ngụ ý mọi capability đã bật; một thư mục chỉ có source **không** ngụ ý mọi capability đã tắt. Việc gating dựa trên bằng chứng thực tế từ adapters.

## Provider và adapter trong planner

Planner duyệt các provider theo thứ tự đăng ký. Mỗi provider đã detected thì gọi `getAdapters()`; mỗi adapter đã detected và eligible thì đưa vào `processCandidateTools`. Các adapter không eligible (detected nhưng không thể chạy, ví dụ thiếu executable) được ghi vào `skippedTools` và **không** được tuyên bố coverage capability — coverage chỉ lấy từ task thực sự được sinh ra.

Vite+ là default fallback cho format/lint JavaScript/TypeScript khi không có toolchain rõ ràng và dự án có `package.json` workspace (để npx resolve workspace không bị lỗi).

Xem thêm: [docs/autofix-planner.md](docs/autofix-planner.md).
