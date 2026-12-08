# GetDeck

[![Bilibili](https://img.shields.io/badge/Bilibili-fb7299?style=flat&logo=bilibili&logoColor=white)](https://space.bilibili.com/501465442)
[![Discord](https://img.shields.io/badge/Discord-5865F2?style=flat&logo=discord&logoColor=white)](https://discord.gg/gcPUgPBGw3)

GetDeck 是一个 Master Duel 卡组截图识别，卡组码查询、生成以及分享的工具。

选择卡组截图后 GetDeck 会自动识别每张卡片以供查看，还可以一键生成卡组码，方便导入游戏使用。

你可以在这里直接使用： [https://get-deck.com](https://get-deck.com)

## 主要功能
- 在浏览器中本地识别卡组截图内容
- 识别准确率高，速度快，支持桌面和移动端
- 支持 Master Duel 卡组码查询与生成

技术栈包括 Next.js、React、Tailwind CSS、ONNX Runtime Web、Rust WebAssembly、pHash 等。

识别流程：添加截图后，先进行图像预处理，再用 YOLO 检测卡片位置，裁剪卡图并提取感知哈希，最后与本地数据库比对，输出识别结果。

卡片哈希数据通过 CI/CD 自动生成，保证数据库及时更新。卡片图片直接从游戏资源获取，保证与游戏一致。

## 自行部署：
1. 安装依赖：npm install
2. 启动开发：npm run dev
3. 构建生产：npm run build

识别处理在本地完成，图片不会被收集。

## 致谢

- [百鸽 (ygocdb.com)](https://ygocdb.com) - 提供卡图 API
- [YAML Yugi](https://github.com/DawnbrandBots/yaml-yugi) - 提供多语言卡片数据
