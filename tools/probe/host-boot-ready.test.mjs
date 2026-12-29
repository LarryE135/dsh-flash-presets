import assert from "node:assert/strict";
import test from "node:test";
import { waitForHost } from "./host-boot/lib/ready.js";

const bundle = { moduleName: "dsh-flash-presets", enabled: true, fiberPhase: "active" };
const shell = { ...bundle, moduleName: "dsh-flash-presets/fl-bash" };

function host(list, overrides = {}) {
  const services = {
    webServer: { getOrigin: () => "http://localhost:8080" },
    pluginInventory: { list },
    ...overrides,
  };
  return { get: name => Object.hasOwn(services, name) ? services[name] : {} };
}

test("等待端口绑定及两个插件激活，返回就绪时的清单", async () => {
  let listening = false, reads = 0;
  const ctx = host(() => {
    assert.ok(listening);
    reads++;
    return { entries: [bundle, reads === 1 ? { ...shell, fiberPhase: "loading" } : shell] };
  }, {
    webServer: { getOrigin() {
      if (!listening) {
        listening = true;
        throw new Error("尚未监听");
      }
      return "http://localhost:8080";
    } },
  });
  const rows = await waitForHost(ctx);
  assert.equal(reads, 2);
  assert.deepEqual(rows.map(row => row.fiberPhase), ["active", "active"]);
});

test("超时指出缺失服务、未激活的插件或无响应的清单查询", async () => {
  const missing = host(assert.fail, { sessionController: undefined });
  await assert.rejects(waitForHost(missing, 10), /超时.*sessionController/);
  await assert.rejects(waitForHost(host(() => ({ entries: [bundle] })), 10), /超时.*fl-bash/);
  await assert.rejects(waitForHost(host(() => new Promise(() => {})), 10), /超时.*pluginInventory/);
});

test("插件启动失败时保留原始诊断", async () => {
  const failed = { ...shell, fiberPhase: "failed", diagnostic: "load error" };
  const ctx = host(() => ({ entries: [bundle, failed] }));
  await assert.rejects(waitForHost(ctx), /fl-bash.*load error/);
});
