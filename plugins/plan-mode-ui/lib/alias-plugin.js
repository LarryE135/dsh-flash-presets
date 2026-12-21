// 历史 preset id 解析兜底子插件（仅 inject agentPresets，桌面端/无 webServer 同样加载）。
import { schedulePresetAliases } from './preset-alias.js?api=2';

export default {
  name: 'dsh-flash-presets/alias',
  inject: ['agentPresets'],
  apply(ctx) {
    schedulePresetAliases(ctx, { verbose: true });
  },
};
