// Magpie host 入口（OpenCode v1 插件形态）。
// magpie.page.service 只声明转发端口，service 本身必须由插件的
// host 部分自己拉起（照 @magpie-community/page-chat 的做法：
// 模块加载时就起服务，server() 只做占位）。
import { startService } from './service.js';

try {
  startService(Number(process.env.MAGPIE_X_PORT || 34772));
} catch (error) {
  console.error(`[magpie-x] service failed to start: ${error.message}`);
}

export default {
  id: 'magpie-x',
  server: async () => ({})
};
