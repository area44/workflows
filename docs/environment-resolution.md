# Environment Resolution

Cách các actions phát hiện runtime, package manager (bao gồm phiên bản) và toolchain của một repository. Triển khai trong:

- `src/environment-resolver.ts` — điều phối và xác thực
- `src/javascript-env/` — phân giải môi trường JavaScript
- `src/python-env/` — phân giải môi trường Python
- `src/setup-plan.ts` — sinh kế hoạch thiết lập
- `tests/` — đặc tả hành vi

Các module này và test của chúng là đặc tả chính xác về hành vi.

## Domains

JavaScript/TypeScript, Python và Rust phân giải độc lập. Một repo có thể chứa bất kỳ tổ hợp nào. Khi không có domain nào được phát hiện, resolution ghi `No JavaScript, Python, or Rust environment detected.` và thành công.

## Luồng phân giải

`run()` trong `src/environment-resolver.ts` thực thi tuần tự:

```mermaid
flowchart TD
    A[Tập tin & cấu hình repo] --> B1[Phân giải domain JS]
    A --> B2[Phân giải domain Python]
    A --> B3[Phân giải domain Rust]
    B1 --> C1{Xác thực tín hiệu JS}
    B2 --> C2{Xác thực cấu hình Python}
    B3 --> C3{Xác thực cấu hình Rust}
    C1 -- xung đột --> FAIL[core.setFailed]
    C2 -- không hợp lệ --> FAIL
    C3 -- không hợp lệ --> FAIL
    C1 -- ok --> D1[Môi trường JS đã phân giải]
    C2 -- ok --> D2[Môi trường Python đã phân giải]
    C3 -- ok --> D3[Môi trường Rust đã phân giải]
    D1 --> E[Tập hợp môi trường]
    D2 --> E
    D3 --> E
    E --> F{validateEnvironment}
    F -- vi phạm --> FAIL
    F -- ok --> G[tạo kế hoạch thiết lập]
    G --> H[core.setOutput]
```

## Quy tắc

- **Phân giải phiên bản được ủy thác** — `actions/setup-node`, `pnpm/setup`, `oven-sh/setup-bun`, `actions/setup-python`, `astral-sh/setup-uv`, `astral-sh/ruff-action` tự chọn phiên bản và cài đặt. Khi chọn `pnpm`, `pnpm/setup` cung cấp nó (và runtime) trực tiếp, do đó các bước setup node/bun bị bỏ qua để tránh cài đặt trùng lặp.
- **Thứ tự ưu tiên runtime** — `devEngines` khai báo, rồi tập tin phiên bản (`.bun-version` vs `.nvmrc`/`.node-version`), rồi package manager (`bun`), ngược lại Node.js. Tín hiệu mâu thuẫn (ví dụ bun + cấu hình node) không viễn thông gây lỗi thay vì áp dụng giải pháp im lặng.
- **Thứ tự ưu tiên package manager** — trường `packageManager`, rồi `devEngines.packageManager`, rồi lockfile (`pnpm-lock.yaml`, `package-lock.json`, `bun.lock`), ngược lại `npm`.
- **Phiên bản package manager** — khi `packageManager` hoặc `devEngines.packageManager` có dạng `name@version` (ví dụ `pnpm@9.1.0`), phiên bản được giữ nguyên xuyên suốt quá trình phân giải và thiết lập, xuất qua output nội bộ `setup-javascript-package-manager-version`.
- **Fail-closed khi manifest không hợp lệ** — nếu `package.json` tồn tại nhưng không đọc được hoặc phân giải JSON thất bại, resolution dừng ngay (ném lỗi). Không fallback sang lockfile hay npm mặc định. Dự án không được đánh dấu là đã phát hiện thành công khi manifest không hợp lệ. Pages và Autofix phải thất bại rõ ràng trước khi thực hiện thiết lập hoặc cài đặt.
- **Xung đột lockfile** — khi có nhiều lockfile và **không có** khai báo `packageManager` / `devEngines.packageManager` rõ ràng, resolution ném lỗi thay vì tự chọn theo thứ tự ưu tiên. Khi có khai báo rõ ràng, ưu tiên khai báo đó. Kết quả phân giải luôn deterministic.
- **Trang bị Pages** — `vite-plus` là toolchain duy nhất được Pages nhận biết để giải quyết build-command mặc định.
- **Package manager Python** — `pip` mặc định; `uv` khi phát hiện `uv.lock` hợp lệ (kèm `pyproject.toml` hợp lệ chứa `[project]`, `[build-system]`, `[tool.uv.workspace]` hợp lệ, hoặc mảng `[tool.uv]` `dev-dependencies` được nhận diện) cho một dự án Python đã xác định. `uv` cũng được chọn khi bảng `[tool.uv]` có kiểu đối tượng trong `pyproject.toml` được phát hiện cho một dự án Python đã xác định: nếu `requirements.txt` tồn tại, uv chạy `uv pip install -r requirements.txt`; nếu không, uv yêu cầu cấu hình dự án hợp lệ (`[project]`, `[build-system]`, `[tool.uv.workspace]` hợp lệ, hoặc mảng `[tool.uv]` `dev-dependencies` được nhận diện) và chạy `uv sync`. `uv.lock` không kèm `pyproject.toml` hợp lệ (có `[project]`, `[build-system]`, `[tool.uv.workspace]` hợp lệ, hoặc mảng `[tool.uv]` `dev-dependencies` được nhận diện) là lỗi. `uv.toml` không phải manifest dự án nhưng có thể đóng góp vào phát hiện uv sau khi dự án Python đã được xác định.
- **Kế hoạch thiết lập thuần túy** — `createSetupPlan(env)` là phép biến đổi thuần túy (không truy cập hệ thống tệp, không side effect) suy từ môi trường đã phân giải, đảm bảo tính nhất quán giữa kế hoạch và môi trường.

## Xử lý xung đột

- Cấu hình hợp lệ → đầu ra runtime/package-manager/toolchain rõ ràng.
- Domain không phát hiện → `detected: false`, không lỗi.
- Cấu hình mâu thuẫn hoặc vi phạm invariant (ví dụ lockfile không kèm manifest bắt buộc) → `core.setFailed` và dừng.

## Bảo trì

Khi hành vi phân giải thay đổi:

- Cập nhật `src/` và thêm/cập nhật test trong `tests/`.
- Giữ luồng mermaid và quy tắc trong tài liệu này đồng bộ.
- Cập nhật tham chiếu trong `README.md` / `pages/README.md` / `autofix/README.md` nếu entrypoint thay đổi.

## Vòng đời Python Autofix

(Xem phần Python Autofix Lifecycle dưới đây — giữ nguyên từ bản trước.)

### Phát hiện dự án Python

- Xác định xem kho lưu trữ có phải là dự án Python dựa trên cấu hình dependency **hoặc mã nguồn Python**.
- Nhận biết: `pyproject.toml` với `[project]` hoặc `[build-system]`, `requirements.txt`, `setup.py`, `setup.cfg`, cấu hình `[tool.uv]` trong `pyproject.toml` (khi nó định nghĩa workspace hợp lệ hoặc mảng `dev-dependencies` được nhận diện).
- Cũng phát hiện dự án Python khi có tệp nguồn `.py`/`.pyi`, ngay cả khi không có manifest dependency.
- `uv.lock` được nhận là tín hiệu dự án nhưng yêu cầu `pyproject.toml` hợp lệ với `[project]`, `[build-system]`, `[tool.uv.workspace]` hợp lệ, hoặc mảng `[tool.uv]` `dev-dependencies` được nhận diện để chọn package manager uv.
- `uv.toml` không phải manifest dự án, nhưng có thể đóng góp vào phát hiện package manager uv sau khi dự án Python đã được xác định.
- Một dự án được phát hiện ngay cả khi không có tệp nguồn `.py`/`.pyi`.
- Dùng để quyết định xem có cài đặt/synchronize dependencies hay không.

### Phát hiện nguồn Python

- Xác định xem có mã nguồn Python nào tồn tại (tệp `.py`/`.pyi` bất cứ nơi nào trong kho, bao gồm thư mục test).
- Dùng để quyết định xem có thực thi các task Ruff lint/format hay không.

### Thực thi theo trình tự

1. **Thiết lập môi trường** — GitHub Actions cung cấp runtime Python và package manager (`actions/setup-python` hoặc `astral-sh/setup-uv`).
2. **Thiết lập Ruff** — `astral-sh/ruff-action` cung cấp executable Ruff.
3. **Chạy autofix** — trình chạy autofix thực hiện vòng đời provider Python:
   - **Cài đặt dependencies** — Chạy các lệnh cài đặt đã chọn trong quá trình phân giải môi trường cho dự án Python đã phát hiện với cấu hình được hỗ trợ. Dự án độc lập (chỉ có nguồn, không có cấu hình dependency) bỏ qua hoàn toàn bước cài đặt.
     - Dự án uv với `uv.lock`: chạy `uv sync`.
     - Dự án uv không có `uv.lock`: chạy `uv pip install -r requirements.txt` khi `requirements.txt` có mặt; ngược lại chạy `uv sync` khi cấu hình dự án/workspace hợp lệ có sẵn (`pyproject.toml` với `[project]`, `[build-system]`, `[tool.uv.workspace]` hợp lệ, hoặc mảng `[tool.uv]` `dev-dependencies` được nhận diện).
     - Dự án pip: cài đặt dependencies từ cấu hình được phát hiện (`requirements.txt`, `pyproject.toml` `[project]`, `setup.py`, `setup.cfg`). Pip không tạo hoặc cập nhật lockfile.
     - Dự án uv: `uv sync` được dùng không có `--locked`, `--frozen`, hoặc `--upgrade`. Điều này cho phép uv cập nhật `uv.lock` khi đồng bộ hóa yêu cầu.
   - **Ruff lint autofix** — Chạy `ruff check --fix .` **chỉ khi** đã phát hiện tệp nguồn Python.
   - **Ruff format** — Chạy `ruff format .` **chỉ khi** đã phát hiện tệp nguồn Python, sau lint autofix.

Lưu ý: Cài đặt dependencies độc lập so với việc thực thi Ruff. Dự án Python chỉ có `uv.lock` mà không có tệp `.py` vẫn sẽ chạy `uv sync`. Nếu cài đặt dependencies thất bại, Ruff **không** thực thi. Action thất bại với lỗi cài đặt dependencies. Kho chỉ chứa JavaScript không bao giờ kích hoạt thiết lập hoặc cài đặt dependencies Python.

### Hành vi khóa uv

- Dự án uv không có `uv.lock`, `uv pip install -r requirements.txt` được dùng bất cứ khi nào `requirements.txt` có mặt. Ngược lại, `uv sync` được dùng khi cấu hình dự án/workspace hợp lệ có sẵn.
- `uv sync` tự động cập nhật `uv.lock` khi lockfile bị thiếu hoặc cũ so với `pyproject.toml`.
- Không chạy lệnh `uv lock` riêng biệt.
- Không sử dụng cờ `--locked`, `--frozen`, hoặc `--upgrade` theo mặc định.

### Hành vi pip

- Cài đặt từ các tập tin cấu hình được phát hiện.
- Không tạo hoặc cập nhật lockfile.
- Dự án độc lập (không có cấu hình dependency) bỏ qua hoàn toàn bước cài đặt.

### Vòng đời Autofix Rust / Cargo

Provider Rust (`src/autofix/providers/rust.ts`) đồng bộ hóa dependencies bằng trình giải quyết gốc của Cargo.

#### Phát hiện dự án Cargo

- Xác định xem kho lưu trữ có phải là dự án Rust/Cargo dựa trên sự hiện diện của `Cargo.toml` (hoặc thành viên workspace).
- Phát hiện các dự án Cargo lồng nhau và Cargo workspace; đối với workspace, đồng bộ hóa chạy một lần từ gốc workspace thay vì một lần trên mỗi thành viên.
- `Cargo.lock` được nhận biết nhưng không bắt buộc để phát hiện.

#### Đồng bộ hóa dependencies

- Chạy `cargo fetch` từ gốc dự án/workspace (`workspaceRootDir ?? cargoTomlDir ?? cwd`) để cho trình giải quyết gốc của Cargo điều chỉnh `Cargo.lock` hiện tại với manifest.
- Chỉ các dự án đã sử dụng `Cargo.lock` mới được đồng bộ hóa. Autofix **không** tự động tạo lockfile bị thiếu (trang trọng các dự án, ví dụ crate thư viện, cố ý không cam kết một lockfile).
- Các phiên bản đã khóa vẫn thỏa mãn ràng buộc được bảo toàn; không có nâng cấp dependencies được thực hiện sớm.
- Không chạy `cargo update`, `cargo update -p <package>`, hoặc `cargo generate-lockfile`.
- Không truyền `--locked`, `--frozen`, hoặc `--offline` theo mặc định, cho phép Cargo cập nhật lockfile và truy cập thông tin registry theo nhu cầu.
- Không sửa đổi `Cargo.lock` theo cách thủ công và không xóa nó như cơ chế khôi phục tự động.

#### Hành vi chính

- Đồng bộ hóa dependencies độc lập so với định dạng/source lint của Rust (không cần các task rustfmt/clippy).
- Chạy sau các provider JavaScript và Python (thứ tự thực thi: JavaScript → Python → Rust).
- Thất bại nhanh khi `RUST_SETUP_OUTCOME=failure` (thiết lập toolchain Rust thất bại).
- Các thất bại trong quá trình phân giải dependencies (`Cargo.toml` không hợp lệ, xung đột phiên bản, dependencies thiếu, thất bại registry/mạng, toolchain không được hỗ trợ) được đưa ra dưới dạng lỗi Autofix.
- Kho chỉ chứa JavaScript- hoặc Python-only không bao giờ kích hoạt thiết lập Rust hoặc đồng bộ hóa Cargo.

## Bối cảnh phát hiện Autofix

Action Autofix (`src/autofix/index.ts`) phân giải môi trường dự án một lần trên mỗi lần gọi `run()` và chuyền ngữ cảnh đã phân giải qua mọi lớp dưới đây, do đó việc kiểm tra môi trường không được lặp lại trong một lần thực thi action:

1. `buildProjectContexts(cwd)` — kiểm tra dự án JavaScript (`inspectJsProjectEnvironment`), phát hiện nguồn Python (`hasPythonSource`), phân giải ngữ cảnh dự án Python một lần (`findPythonProjectContext`), phát hiện dự án Rust/Cargo (`hasRustProject`), và dẫn cờ dự án Python/Rust (`hasPythonProject`, `hasRustProject`), chuyển qua ngữ cảnh đã tính toán trước để nó không phải đi lại hoặc kiểm tra lại.
2. **Planner** (`src/autofix/planner/index.ts`) — xây dựng `effectiveContext` từ ngữ cảnh được cung cấp, mang `python.hasSource`, `python.hasProject`, và `rust.hasProject` đi theo. Các cuộc gọi `detect()` của provider và adapter đọc các cờ đã tính toán trước thay vì tự probe filesystem.
3. **Providers** — `JavaScriptLanguageProvider.detect`, `PythonLanguageProvider.detect`, và `RustLanguageProvider.detect` đọc `context.javascript.env.hasPackageJson` / `context.python.hasProject` / `context.rust.hasProject`; `runPythonProvider` truyền ctx/hasSource/isProject đã tính toán trước đến `detectPythonPackageManager`, do đó `findPythonProjectContext` không được gọi lần thứ hai.
4. **Trạng thái Vite+** (`src/autofix/adapters/javascript/tools.ts`, `src/autofix/planner/index.ts`) — trạng thái phát hiện Vite+ (`resolveVitePlusState`, bao gồm việc phân giải nhịp `vp`) được giải quyết một lần trên mỗi lần thực thi kế hoạch trong `Planner.plan()` và lưu trên `effectiveContext.javascript.vitePlusState`. `VitePlusAdapter.detect()` và `plan()` đọc nó từ ngữ cảnh thay vì tự phân giải lại khi nó có mặt. Khi người gọi gọi trực tiếp phương thức adapter trên một ngữ cảnh thiếu `vitePlusState`, mỗi phương thức tự fallback đến cuộc gọi riêng `resolveVitePlusState(context)` của nó (detect() và plan() không chia sẻ trạng thái với nhau); không có bộ nhớ cache可变 được giữ trên instance adapter đơnleton, nên trạng thái cũ không bao giờ sızı ra giữa các lần gọi `run()`. Trong luồng `run()` bình thường, Planner luôn pre-resolve trạng thái Vite+ một lần, nên detect() và plan() chia sẻ một trạng thái đã giải quyết duy nhất.
5. **Package manager JavaScript** (`src/autofix/providers/javascript.ts`) — `runJsProvider` bảo toàn `context.javascript.packageManager` (phân tán `{ ...context.javascript, env: jsEnv }`) thay vì thay thế `javascript` chỉ bằng `env`, do đó `installAndExecuteJsTasks` → `resolveJsPm` trả về sớm và `resolveJsPackageManager` không được gọi lần thứ hai.

### Thời gian sống và làm vô hiệu

Ngữ cảnh đã phân giải là giá trị ngắn sống, trên mỗi lần gọi `run()`. Nó được xây dựng từ filesystem ở đầu `run()` và bị hủy khi `run()` trả về. Không có bộ nhớ cache global, module-level, hoặc adapter-instance được dùng, do đó không có vấn đề làm vô hiệu hóa: một lần kiểm tra mới được thực hiện trên mỗi lần gọi `run()`, và kết quả phát hiện luôn phản ánh trạng thái dự án hiện tại trên đĩa. Trạng thái Vite+ và phân giải package manager do đó được phạm vi cho một lần gọi `run()` duy nhất qua ngữ cảnh chúng được lưu trên, không phải thông qua trường adapter hoặc module lâu dài.

### Vite+ Default Fallback và Provisioning

Công cụ cụ thể giữ ưu tiên theo khả năng (Biome, Oxfmt, Prettier, Oxlint, ESLint, theo thứ tự đó); planner bỏ qua chỉ những khả năng mà công cụ trước đó đã bao quát. Vite+ là default fallback cho bất kỳ khả năng format/lint nào chưa được bao quát: `vitePlusDetect` (`src/autofix/adapters/javascript/tools.ts`) đánh dấu nó đủ điều kiện cho nguồn JavaScript/TypeScript bên trong một package workspace (`hasSource && hasPackageJson`) ngay cả khi chưa có nhịp `vp`. Thực thi (`src/autofix/tool-provisioning.ts`) phân biệt ba trạng thái khả dụng thay vì coi chúng như nhau:

- **Khai báo trong dự án** (`vite-plus` hoặc dependency `@voidzero-dev/vite-plus*`): nhịp được dự kiến từ `node_modules/.bin` sau cài đặt dependencies của dự án thông thường.
- **Trên PATH**: phân giải trực tiếp (nhịp dự án trước, rồi PATH).
- **Không có cả hai**: gói được cung cấp tạm thời thông qua `npx --yes --package vite-plus@<version> vp <args>` (cú pháp `--package` là bắt buộc vì gói cung cấp nhịp `vp`/`vpr`/`vpx` và không có nhịp nào tên là `vite-plus`). Action Autofix không có bước thiết lập Vite+, do đó không task nào được phépDeclare nguồn `action-setup` cho Vite+.

Một `package.json` workspace là yêu cầu cho fallback: `vp` được chạy thông qua npx bị lỗi giải quyết workspace (`Package not found in workspace`) trong cây không có workspace, do vậy cây chỉ có nguồn không có `package.json` không lập kế hoạch task Vite+ (một `vp` đã có trên PATH vẫn bao quát chúng).

### Kết quả

Trong một lần gọi `run()`, mỗi việc sau được thực hiện tối đa một lần:

- `hasPythonSource(cwd)` (đi thư mục)
- `hasPythonProject(cwd)` (phát hiện manifest)
- `findPythonProjectContext(cwd)` (kiểm tra ngữ cảnh dự án)
- `inspectJsProjectEnvironment(cwd)` (kiểm tra dự án JavaScript)
- `resolveVitePlusState(context)` / `resolveProjectBinary(context.cwd, "vp")` (phát hiện Vite+)
- `resolveJsPackageManager(...)` (phân giải package manager JavaScript)

Phân giải package manager chạy một lần trên đường thành công (trong `buildProjectContexts()`). Nếu `resolveJsPm()` ném lỗi ở đó, lỗi bị nuốt, `packageManager` được để lại `undefined`, và provider JavaScript có thể cố gắng phân giải lại trong thời gian thực thi để đưa ra lỗi thích hợp. Lập luận "tối đa một lần" do đó bao gồm đường thành công bình thường; một lần phân giải thất bại ban đầu có thể kích hoạt một lần thử lại trong thời gian thực thi.
