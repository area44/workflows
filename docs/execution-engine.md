# Execution Engine

Command execution, error handling và process lifecycle trong `src/autofix/engine.ts` (qua `docs/errors.md` để xem chi tiết mô hình lỗi).

## Thực thi task

`ExecutionEngine.executeTasks()` chạy tasks tuần tự với chính sách **continue-on-error** cho lỗi thông thường: một task thất bại ghi lại lỗi nhưng không dừng các task còn lại. Tất cả lỗi được tập hợp (theo thứ tự) và báo cáo cùng nhau qua `core.setFailed` sau khi mọi provider đã chạy, nên thất bại của một ngôn ngữ không che khuất chẩn đoán của ngôn ngữ khác.

## Vòng đời tiến trình

- Giải quyết executable trước khi ghi dòng log `Executing:` — executable không có sẵn không bao giờ tạo dòng log误导.
- Thực thi nhịp tên + mảng tham số (không qua `sh -c` / `bash -c`), nên các ký tự shell được coi như văn bản đối số, không phải toán tử điều khiển.
- Timeout và cancellation là opt-in, không áp dụng mặc định.
- Khi không thể kill tiến trình (forced kill thất bại), kết quả là `TaskTerminationError` (không phải clean timeout/cancel) vì tiến trình có thể vẫn chạy.

## Ràng buộc

- Không chạy script chưa được xác minh.
- Không bỏ qua lỗi trong command chain.
- Mỗi thất bại được gắn id và lệnh của task để dễ chẩn đoán.
