// 版本校验、安装引用同步和文档审计使用同一份 README 清单。
export const readmeVersionPrefixes = {
  "README.md": "当前版本：v",
  "README.en.md": "Current version: ",
  "README.ru.md": "Текущая версия: ",
};
export const readmeFiles = Object.keys(readmeVersionPrefixes);

// Shields 静态徽章用双连字符表示版本中的一个连字符。
export const dshBadge = /(?<=<img [^>\n]*src=")https:\/\/img\.shields\.io\/badge\/DSH-[^"\n]+/g;
export const dshBadgeUrl = range =>
  "https://img.shields.io/badge/DSH-" + encodeURIComponent(range).replaceAll("-", "--") + "-181f1b?style=flat-square";
