// Supabase 公開連線設定（僅使用前端公開金鑰 Publishable Key，絕不可放入 Secret Key）
window.APP_CONFIG = Object.freeze({
  SUPABASE_URL: 'https://wdxkibqaotbulvckbnqa.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_9gcF8Pl_crbR3n1vm6x1_w_rTkGUr-y',
  CREDIT_CARD_CLOSING_DAY: 17,
  CREDIT_CARD_DUE_DAY: 2,
  DEFAULT_FALLBACK_CATEGORY: '雜費',
  // 與 stock-tracker/app/database.py 同步之預設 11 大支出分類與關鍵字（啟動後會動態載入 Supabase category_keywords）
  DEFAULT_EXPENSE_CATEGORIES: [
    { name: '食物', keywords: '食物,早餐,午餐,中餐,晚餐,宵夜,便當,炒飯,拉麵,小吃,餐廳,聚餐,零食,全聯,超商,吃飯', sortOrder: 10 },
    { name: '飲料', keywords: '飲料,手搖,咖啡,拿鐵,奶茶,紅茶,綠茶,星巴克,路易莎,50嵐,清心,迷客夏,麻古,茶飲', sortOrder: 20 },
    { name: '生活用品', keywords: '生活用品,日用品,衛生紙,洗髮精,沐浴乳,牙膏,洗衣精,清潔,文具,五金,藥妝,寶雅,無印', sortOrder: 30 },
    { name: '交通', keywords: '交通,車資,捷運,公車,計程車,Uber,高鐵,火車,台鐵,客運,悠遊卡,TPASS,加油,停車,過路費,機車', sortOrder: 40 },
    { name: '醫療', keywords: '醫療,看診,掛號,診所,醫院,牙醫,藥局,買藥,復健,健檢', sortOrder: 50 },
    { name: '旅遊', keywords: '旅遊,機票,門票,景點,租車,伴手禮,行程,出國,樂園', sortOrder: 60 },
    { name: '住宿', keywords: '住宿,飯店,旅館,民宿,青旅,露營,Agoda,Booking,Airbnb,訂房', sortOrder: 70 },
    { name: '稅金', keywords: '稅金,所得稅,牌照稅,燃料稅,房屋稅,地價稅,關稅,稅款', sortOrder: 80 },
    { name: '保險', keywords: '保險,壽險,醫療險,意外險,車險,旅平險', sortOrder: 90 },
    { name: '訂閱', keywords: '訂閱,訂閱費用,Netflix,Spotify,YouTube,iCloud,Google One,會員,月費', sortOrder: 100 },
    { name: '雜費', keywords: '雜費,理髮,修繕', sortOrder: 110 }
  ],
  INCOME_CATEGORIES: ['薪資', '獎金', '股息', '兼職副業', '其他收入', '其他']
});
