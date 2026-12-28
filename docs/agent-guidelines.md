# Agent Documentation Policy

Quy tắc bắt buộc cho mọi agent (và con người) khi sửa code trong kho này. Mục tiêu: docs không bao giờ bị lỗi thời so với code.

## Nguyên tắc cốt lõi

> **Code thay đổi behavior thì docs mô tả behavior đó phải được xem xét và cập nhật trong cùng PR.**

Docs không phải là tài liệu tham khảo sau sự kiện — nó là hợp đồng (contract) mà code phải tuân thủ. Nếu code và docs phân kỳ, code là nguồn đúng tạm thời, nhưng PR không được hoàn thành cho đến khi docs được sửa cho khớp.

## Bắt buộc trước khi sửa logic

1. **Đọc tài liệu subsystem liên quan.** Trước khi thay đổi một module, agent phải đọc docs mô tả subsystem đó (xem bảng bên dưới) để hiểu contract, invariant và ranh giới trách nhiệm.
2. **Xác định contract và invariant đang bị ảnh hưởng.** Mọi thay đổi behavior phải liệt kê các contract/invariant liên quan và xác nhận chúng vẫn đúng sau khi thay đổi — hoặc cập nhật docs nếu contract thay đổi.
3. **Cập nhật docs trong cùng PR.** Khi thay đổi behavior, agent phải cập nhật docs tương ứng trong cùng PR. Không được để docs lỗi thời sau khi PR merge.
4. **Không thay đổi behavior chung của Autofix và Pages mà thiếu regression tests.** Mọi behavior công khai đã dokument hóa phải có test couverture.

## Khi bắt buộc cập nhật docs

| Loại thay đổi                                                          | Tài liệu phải xem xét/cập nhật                |
| ---------------------------------------------------------------------- | --------------------------------------------- |
| Thay đổi kiến trúc, dependency, luồng dữ liệu tổng thể                 | `docs/architecture.md`                        |
| Thay đổi quy tắc detect language, capability, provider contract        | `docs/language-providers.md`                  |
| Thay đổi runtime, package manager, lockfile, fail-closed, phiên bản PM | `docs/environment-resolution.md`              |
| Thay đổi task identity, deduplication, planning, conflict              | `docs/autofix-planner.md`                     |
| Thay đổi command execution, error handling, process lifecycle          | `docs/errors.md` + `docs/execution-engine.md` |
| Thay đổi build-command, environment, biến site của Pages               | `docs/pages.md`                               |
| Thay đổi kiến trúc test, ranh giới test, yêu cầu regression            | `docs/testing.md`                             |
| Thay đổi scripts, workflow, build, distribución src↔dist               | `docs/maintenance.md`                         |
| Thay đổi quy trình xử lý manifest không hợp lệ / identifier            | `docs/security.md`                            |
| Quy tắc bắt buộc xem xét docs khi sửa code                             | `docs/agent-guidelines.md`                    |

## Khi KHÔNG cần sửa docs

Nếu logic không thay đổi và docs vẫn chính xác, agent **không** cần sửa docs chỉ để tạo thay đổi hình thức (no-op doc churn).

## Bắt buộc trong mỗi PR

PR phải giải thích:

- Tài liệu nào đã cập nhật, hoặc
- Vì sao không cần cập nhật tài liệu nào (logic không thay đổi behavior đã dokument hóa).

Nếu PR thay đổi public API, provider contract, planner contract, hoặc execution flow, PR phải cập nhật `docs/architecture.md` và subsystem docs liên quan.

## Bản đồ subsystem → tài liệu

```
Language Providers → Planner → Generic Execution Engine → Environment Resolver
```

| Subsystem            | Tài liệu chính                   | Nội dung                                             |
| -------------------- | -------------------------------- | ---------------------------------------------------- |
| Kiến trúc tổng thể   | `docs/architecture.md`           | Dependency, luồng dữ liệu, ranh giới giữa 4 lớp trên |
| Language Providers   | `docs/language-providers.md`     | Quy tắc detect, capability, provider contract        |
| Environment Resolver | `docs/environment-resolution.md` | Runtime, PM, lockfile, version, fail-closed          |
| Autofix Planner      | `docs/autofix-planner.md`        | Task identity, deduplication, conflict               |
| Execution Engine     | `docs/execution-engine.md`       | Command execution, lỗi, vòng đời tiến trình          |
| Pages                | `docs/pages.md`                  | Build command, environment, biến site                |
| Testing              | `docs/testing.md`                | Kiến trúc test, ranh giới, regression                |
| Distribution         | `docs/maintenance.md`            | Quan hệ src↔dist, check-dist, quy trình build        |

Mỗi quy tắc quan trọng chỉ có **một** nguồn định nghĩa chính thức. Không tạo tài liệu trùng lặp hoặc bản sao của source code.
