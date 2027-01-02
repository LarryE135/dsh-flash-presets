// v0.4.5 (2625df0de367cb652a7be929d7a511a4d831fca4) 与 v0.4.6-alpha1
// (a66e498322adb2ba63b5390a0c16e70303764326) 的独立安装器输出相同。
// 以各标签执行 merge-presets --installer，空 profile 及带 v3/lite/balance 存根的 profile，
// 不设置压缩覆盖。每组依次为 v3.5、v3、lite、balance。只接受当前平台，两个工具开关都参与摘要。
import { createHash } from 'node:crypto';

const fingerprints = new Set(process.platform === 'win32' ? [
  // 0.4.0-rc.2
  '9bab891465f36467fabf2a20659fd4c3c8dbff1bf4c8bf1ac1bad56ce7fd3b25',
  'ce672bc58f3c9070b894ccb51be80882683bf71705e5ffd7e0ce46154ffbc6f8',
  'cdfdd41f1b7becbf035be9d3eaf812bf17cb8d589afc9f03bf038a8dd85b6b70',
  '317e860b394600de6800b3df10c2d274a2a430ab7cfb9a55572bd4475bcdef7b',
  // 0.3.0-rc.4
  '7e1efcfac7fbaa266ca872766f85eed8280dc7723ab0eaadebc361e4c4f4509b',
  '588915722934498811f5ea44e896119ec1811b2ecac127d3052b4a87caf4b5d3',
  '48fac450fa297b4f33ffb36d8ed99ec1d3961521bc453c6bc20690f260195f5f',
  'e11e1ea14487ae3ab43205e3e99c1f28db7ed2195cd34ab26841a2523acbb374',
] : [
  // 0.4.0-rc.2
  'a076b279d3b61ca07d35307cb8e7d1d4f20aec21af2640dcb3cbbe2f79f362ea',
  '55193af8d4d545b098cf683437bc30513a16d1744ca5b3263679a61f2bfba1b6',
  '9527ae6114079d19041f7250a5d80516d5831c0236dfbce40d45b46c3574635c',
  '84f59f02a2ea2b6428a485c6afa2eabd7a13b8b912b2cecee0824019df1c091a',
  // 0.3.0-rc.4
  '8436c686202408ae04062dc11fa9ce7f89f260570e863292475aa600fe435b00',
  'e843ef4bebfeef6fd08db35a9063f86ea49be9d1bc1a6ecf7d8dea3f739cb347',
  '611c9a53cbf51974a6a2757fecf38a63b19c21a97f56173e09621d98eb153d51',
  '31514ec5dda21064f8e59a46a56ccb7eb487b97b4481937b1d46393f104702b3',
]);

// 仅对映射键排序，保留完整插件列表顺序、标量类型、规则和全部开关。
// 拒绝别名、循环和 JSON 会静默转换的值（例如时间戳、非有限数）。
export function isHistoricalInstallerRow(row) {
  const seen = new Set();
  function canonical(value) {
    if (value === null || ['string', 'boolean'].includes(typeof value) || Number.isFinite(value)) return value;
    if (typeof value !== 'object' || seen.has(value)) throw new Error('非静态配置');
    seen.add(value);
    if (Array.isArray(value)) return value.map(canonical);
    if (Object.getPrototypeOf(value) !== Object.prototype) throw new Error('非普通映射');
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  try {
    return fingerprints.has(createHash('sha256').update(JSON.stringify(canonical(row))).digest('hex'));
  } catch { return false; }
}
