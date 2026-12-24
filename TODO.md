# KeepDroid TODO & Future Enhancements

Tracked backlog items deferred from current milestones so architectural notes stay preserved alongside the codebase.

## Multi-Device Concurrent Transfers (Per-Device Lock)

- **Current behavior**: Desktop enforces a single global active operation lock (`AppState` in `apps/desktop/src-tauri/src/lib.rs`) and renders one global `TransferActivityBar` in `apps/desktop/src/App.tsx`.
- **Target behavior**: Enforce mutual exclusion **per device serial** (one active backup/transfer per phone), while allowing multiple connected Android devices with distinct serials to back up or transfer concurrently.
- **Required changes**:
  1. **Backend lock table**: Replace `AppState`'s single `Option<ActiveOperation>` with `HashMap<DeviceSerial, ActiveOperation>`, keeping RAII `OperationGuard` per device and changing `cancel_active_operation` to accept a target `serial` or `task_id`.
  2. **Task-scoped event stream**: Wrap `keepdroid://event` payloads with `{ task_id, serial, event }` so concurrent progress ticks and folder queue updates never interleave across devices.
  3. **Multi-task desktop activity dock**: Store `activities` and `telemetry` keyed by `task_id` in `App.tsx`, and render compact switcher pills in `TransferActivityBar` when 2+ devices are transferring simultaneously so each device can be inspected, minimized, or cancelled independently.
