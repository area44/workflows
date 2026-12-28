# Autofix Planner

Task identity, deduplication, planning và conflict resolution trong `src/autofix/planner/index.ts`.

## Task identity

Một task được định danh bởi cặp `id@cwd`. Planner **chỉ** loại bỏ task trùng lặp khi chúng thực sự giống nhau về mặt ngữ nghĩa:

- Cùng `id`, cùng `cwd`, cùng `executable`, cùng `args`, cùng `capability`, cùng `capabilities`.

Bất kỳ sai khác nào trong những trường đó với cùng `id@cwd` là một **xung đột (conflict)** và planner ném lỗi (fail-closed), không bao giờ nhạy bỏ task âm thầm.

## Deduplication

`deduplicateTasks()` giữ bản đầu tiên của mỗi task ngữ nghĩa giống nhau, loại bỏ các bản trùng lặp hoàn toàn. Nếu phát hiện conflict, ném `Error` với thông điệp mô tả cả hai ngữ nghĩa. Điều này đảm bảo:

- Không làm mất task hoặc capability coverage của từng project member.
- Không tạo task trùng lặp về mặt ngữ nghĩa.
- Kết quả resolve luôn deterministic.

## Quy trình lập kế hoạch

1. Xây dựng `effectiveContext` từ `ProjectContext` (tính toán capabilities cho javascript/python/rust nếu chưa có).
2. Duyệt providers theo thứ tự đăng ký; mỗi provider đã detected gọi `getAdapters()`.
3. Mỗi adapter đã detected & eligible gọi `adapter.plan(context)`.
4. Lọc task theo capability đang bật (`filterTasksByCapability`).
5. Vite+ fallback chạy theo workspace root và các member độc lập, tracked per scope.
6. Deduplicate tasks (phát hiện conflict nếu có).
7. Sinh `PlannedExecution` (tasks, selectedTools, skippedTools, summary).

## Capability coverage

Coverage được lấy từ **task thực sự phát sinh**, không từ khai báo capability của adapter. Adapter declares capability nhưng không sinh task ⇒ không Claim coverage, để adapter khác cùng scope vẫn có thể cung cấp capability đó.

## Ràng buộc quan trọng

- Không âm thầm làm mất task.
- Không làm mất capability coverage của từng project member.
- Không tự ý fallback khi fallback có thể che giấu lỗi cấu hình.
- Mọi thay đổi behavior planner phải có regression test trong `tests/unit/planning/`.
