import type { Locale } from '@/app/i18n';

export interface LocalizedText {
    zh: string;
    ja: string;
    en: string;
}

export interface MaintenanceEntry {
    id: string;
    date: string;
    items: LocalizedText[];
}

export const MAINTENANCE_ENTRIES: MaintenanceEntry[] = [
    {
        id: '2026-12-25',
        date: '2026.12.25',
        items: [
            {
                zh: '上线了发现页面',
                ja: '発見ページを公開',
                en: 'Launched the Discover page',
            },
            {
                zh: '优化了网站使用体验',
                ja: 'サイト全体の利用体験を改善',
                en: 'Improved overall site user experience',
            },
        ],
    },
    {
        id: '2026-12-24',
        date: '2026.12.24',
        items: [
            {
                zh: '优化了 YDK 导入的兼容性',
                ja: 'YDKインポートの互換性を改善',
                en: 'Improved YDK import compatibility',
            },
        ],
    },
    {
        id: '2026-12-10',
        date: '2026.12.10',
        items: [
            {
                zh: '更新了卡组码接口版本',
                ja: 'デッキコードAPIのバージョンを更新',
                en: 'Updated deck-code API version',
            },
        ],
    },
    {
        id: '2026-12-06',
        date: '2026.12.06',
        items: [
            {
                zh: '重构底层生成链路并大幅扩容服务池，现在生成卡组码会很快了~',
                ja: 'デッキコード生成基盤を刷新・大幅増強し、デッキコード生成がとても速くなりました~',
                en: 'Revamped the underlying generation pipeline and expanded server capacity — generating deck codes is much faster now~',
            },
            {
                zh: '优化国内访问体验，大幅提升了网站的加载速度，卡图等内容现在应该会很快加载了',
                ja: 'サイトの読み込み速度を大幅に改善し、カード画像なども素早く表示されるようになりました',
                en: 'Significantly boosted overall loading speed so card images and assets load much faster',
            },
            {
                zh: '新增识别可能出错时的生成前提醒并跟进最新天梯禁限卡表，首页新增「试试示例截图」快速体验，重新整理了卡片数据库',
                ja: '誤認識の可能性がある際の生成前アラートと最新ランク戦リミットレギュレーション対応を追加し、トップページの「サンプルを試す」追加・カードDBの再整理を実施',
                en: 'Added pre-generation recognition alerts and synced with the latest Ranked banlist, plus "Try a sample screenshot" on the homepage and card database reorganization',
            },
        ],
    },
    {
        id: '2026-12-05',
        date: '2026.12.05',
        items: [
            {
                zh: '添加了卡组码查询功能，现在可以查看任意卡组码的内容了~',
                ja: 'デッキコード照会機能を追加し、任意のデッキコードの内容を確認できるようになりました~',
                en: 'Added deck code lookup so you can now view the contents of any deck code~',
            },
            {
                zh: '优化异画映射逻辑，修复卡组包含异画、超框卡时，生成的卡组码会有遗漏的问题',
                ja: '絵違いマッピングを改善し、絵違い・オーバーフレームカードを含むデッキでデッキコードに抜けが生じる問題を修正',
                en: 'Improved alt-art mapping to fix missing cards in generated deck codes when alt-art or overframe cards are included',
            },
            {
                zh: '优化卡组码生成服务的稳定性，减少生成失败的情况',
                ja: 'デッキコード生成サービスの安定性を改善し、生成失敗を軽減',
                en: 'Improved deck-code generation service stability to reduce failed requests',
            },
            {
                zh: '优化了iOS 下的网站使用体验',
                ja: 'iOSでのウェブサイト利用体験を改善',
                en: 'Improved the overall web experience on iOS devices',
            },
        ],
    },
    {
        id: '2026-12-04',
        date: '2026.12.04',
        items: [
            {
                zh: '优化网络加载流程，缩减首次访问需下载的资源体积，改善加载速度',
                ja: 'ネットワーク読み込み処理を最適化し、初回アクセス時のダウンロード容量を削減して読み込み速度を改善',
                en: 'Optimized network loading and reduced initial download size for faster first-visit startup',
            },
            {
                zh: '清理了识别库中的衍生物与测试占位卡，修正部分同名卡的识别偏差',
                ja: '認識データベースからトークンやダミーカードを整理し、一部同名カードの誤認識を修正',
                en: 'Cleaned tokens and placeholder entries from the recognition database and fixed mis-matches on duplicate-name cards',
            },
        ],
    },
    {
        id: '2026-11-07',
        date: '2026.11.07',
        items: [
            {
                zh: '卡片数据的自动解包适配了游戏客户端更新',
                ja: 'カードデータの自動抽出をゲームクライアント更新に対応',
                en: 'Updated automated card-data unpacking for the latest game client update',
            },
        ],
    },
    {
        id: '2026-09-22',
        date: '2026.09.22',
        items: [
            {
                zh: '完善了识别模型的本地缓存',
                ja: '認識モデルのローカルキャッシュ対応を改善',
                en: 'Improved local caching for the recognition model',
            },
        ],
    },
    {
        id: '2026-09-07',
        date: '2026.09.07',
        items: [
            {
                zh: '优化同名异画卡的识别',
                ja: '同名絵違いカードの認識を最適化',
                en: 'Improved recognition for alternate-art prints of the same card',
            },
        ],
    },
    {
        id: '2026-08-06',
        date: '2026.08.06',
        items: [
            {
                zh: '支持识别新的超框卡~',
                ja: '新しいオーバーフレームカードの認識に対応~',
                en: 'Added recognition support for new overframe cards~',
            },
            {
                zh: '优化自动更新流程，更好的识别游戏停服维护',
                ja: '自動更新フローを改善し、ゲームメンテナンス時間帯をより正確に判定',
                en: 'Improved the auto-update flow to better detect game maintenance windows',
            },
        ],
    },
    {
        id: '2026-07-25',
        date: '2026.07.25',
        items: [
            {
                zh: '完善了随游戏更新的自动解包流程，移除了一些异常卡片数据',
                ja: 'ゲーム更新に合わせた自動抽出フローを整備し、一部異常なカードデータを除外',
                en: 'Refined the automated unpacking flow for game updates and removed anomalous card entries',
            },
        ],
    },
    {
        id: '2026-03-19',
        date: '2026.03.19',
        items: [
            {
                zh: '适配新版游戏资源格式，提升多语言卡片数据同步的稳定性',
                ja: '新しいゲームアセット形式に対応し、多言語カードデータ同期の安定性を向上',
                en: 'Adapted to updated game asset formats and improved multilingual card sync reliability',
            },
        ],
    },
    {
        id: '2026-02-24',
        date: '2026.02.24',
        items: [
            {
                zh: '修复手机端左右划卡时误触浏览器返回的问题，优化深色模式配色与卡面动效细节',
                ja: 'モバイルでカードをスワイプ中に誤って戻る操作になる問題を修正し、ダークモード配色とアニメーションを調整',
                en: 'Fixed accidental browser back-swipes on mobile and refined dark-mode colors and card animations',
            },
        ],
    },
    {
        id: '2026-02-15',
        date: '2026.02.15',
        items: [
            {
                zh: '新增卡组手动编辑功能，支持搜索加卡、替换、删除与复制单卡，主卡组不满 40 张时给出提示~',
                ja: 'デッキの手動編集機能を追加（検索追加・置換・削除・1枚複製）、メイン40枚未満時の注意表示を追加~',
                en: 'Added manual deck editing (search to add, replace, delete, duplicate) with a notice when Main Deck is under 40 cards~',
            },
            {
                zh: '优化卡图加载速度',
                ja: 'カード画像の読み込み速度を改善',
                en: 'Improved card image loading speed',
            },
        ],
    },
    {
        id: '2026-02-12',
        date: '2026.02.12',
        items: [
            {
                zh: '支持简中、日语、英语界面与卡图切换',
                ja: '中国語・日本語・英語のUIとカード画像切り替えに対応',
                en: 'Added Chinese, Japanese, and English UI and card art switching',
            },
            {
                zh: '扩容了卡组码生成服务，提升多人同时使用时的成功率',
                ja: 'デッキコード生成サービスを拡張し、同時利用時の成功率を向上',
                en: 'Expanded deck-code generation capacity for better reliability under concurrent use',
            },
        ],
    },
    {
        id: '2026-02-09',
        date: '2026.02.09',
        items: [
            {
                zh: '启用主域名 get-deck.com',
                ja: 'メインドメイン get-deck.com を公開',
                en: 'Launched the primary domain get-deck.com',
            },
            {
                zh: '支持导入与导出 .ydk 卡组文件，首页新增已生成卡组码计数~',
                ja: 'YDKファイルのインポート・エクスポートに対応し、トップページに累計生成数を表示~',
                en: 'Added .ydk deck import/export and a generated deck-code counter on the homepage~',
            },
        ],
    },
    {
        id: '2026-02-04',
        date: '2026.02.04',
        items: [
            {
                zh: '支持生成带二维码的卡组分享长图与在线预览页，新增本地识别历史记录',
                ja: 'QRコード付き共有画像・オンライン閲覧ページ、およびローカル認識履歴機能を追加',
                en: 'Added QR share images, online deck preview links, and local recognition history',
            },
        ],
    },
    {
        id: '2026-01-12',
        date: '2026.01.12',
        items: [
            {
                zh: 'GetDeck 初版上线，支持上传 Master Duel 卡组截图在本地识别卡片并生成卡组码~',
                ja: 'GetDeck 初版公開。Master Duelのデッキスクリーンショットをローカルで認識し、デッキコードを生成可能に~',
                en: 'Initial release of GetDeck: local in-browser Master Duel deck screenshot recognition and deck-code generation~',
            },
        ],
    },
];

export function pickLocalized(text: LocalizedText, locale: Locale): string {
    return text[locale] || text.zh;
}
