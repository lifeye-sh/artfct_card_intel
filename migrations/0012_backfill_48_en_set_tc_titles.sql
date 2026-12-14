-- ============================================================================
-- ARTFCT Card Intelligence — Backfill Remaining 48 EN Set `zh-HK` Titles (v2.6.1)
-- Migration: 0012_backfill_48_en_set_tc_titles.sql
-- Target Engine: PostgreSQL 18 (idempotent, respects manual_overrides)
-- ============================================================================
-- Resolves all 48 remaining `SET` entries in `catalog.v_missing_tc_titles`
-- while preserving authentic English `set_name_en` / `set_name_primary` for EN sets.
-- ============================================================================

WITH tc_backfill (set_id, tc_title, sc_title) AS (
    VALUES
        ('PTCG-EN-30C',      '超級進化：30週年慶典',              '超级进化：30周年庆典'),
        ('PTCG-EN-30C-2',    '超級進化：30週年慶典 經典收藏',      '超级进化：30周年庆典 经典收藏'),
        ('PTCG-EN-30C-3',    '超級進化：30週年慶典 比卡超收藏',    '超级进化：30周年庆典 皮卡丘收藏'),
        ('PTCG-EN-ASR-2',    '劍盾10：星耀反擊 訓練家畫廊',        '剑盾10：星耀反击 训练家画廊'),
        ('PTCG-EN-BA22',     '對戰學院 2022',                     '对战学院 2022'),
        ('PTCG-EN-BA24',     '對戰學院 2024',                     '对战学院 2024'),
        ('PTCG-EN-BLE',      '吊卡限定特典系列',                  '吊卡限定特典系列'),
        ('PTCG-EN-BS-2',     '初版基礎擴充包（無影版）',           '初版基础补充包（无影版）'),
        ('PTCG-EN-BST-2',    'EX 對戰競技場',                     'EX 对战竞技场'),
        ('PTCG-EN-BTA',      '對戰學院',                          '对战学院'),
        ('PTCG-EN-CEL-2',    '25週年歡慶：經典收藏系列',           '25周年欢庆：经典收藏系列'),
        ('PTCG-EN-CL',       '寶可夢集換式卡牌遊戲 Classic',       '宝可梦集换式卡牌游戏 Classic'),
        ('PTCG-EN-CRI',      '超級進化04：混沌崛起',              '超级进化04：混沌崛起'),
        ('PTCG-EN-CRZ-2',    '劍盾：王冠天頂 伽勒爾畫廊',          '剑盾：王冠天顶 伽勒尔画廊'),
        ('PTCG-EN-DLR',      '超級進化06：三角統治',              '超级进化06：三角统治'),
        ('PTCG-EN-DP',       '鑽石＆珍珠 基礎擴充包',              '钻石＆珍珠 基础补充包'),
        ('PTCG-EN-FPP',      '最初夥伴紀念包',                    '最初伙伴纪念包'),
        ('PTCG-EN-GEN-2',    '世代：光輝收藏系列',                '世代：光辉收藏系列'),
        ('PTCG-EN-HIF-2',    '隱秘命運：異色寶庫',                '隐秘命运：异色宝库'),
        ('PTCG-EN-KSS',      '卡洛斯起始套組',                    '卡洛斯起始套组'),
        ('PTCG-EN-LOR-2',    '劍盾11：迷失深淵 訓練家畫廊',        '剑盾11：迷失深渊 训练家画廊'),
        ('PTCG-EN-LTR-2',    '傳說寶藏：光輝收藏系列',             '传说宝藏：光辉收藏系列'),
        ('PTCG-EN-MEE',      '超級進化 基本能量系列',              '超级进化 基本能量系列'),
        ('PTCG-EN-MEG',      '超級進化01：超級進化',              '超级进化01：超级进化'),
        ('PTCG-EN-PFL',      '超級進化02：幻影烈焰',              '超级进化02：幻影烈焰'),
        ('PTCG-EN-POP1',     'POP 大賽特典系列 1',                'POP 大赛特典系列 1'),
        ('PTCG-EN-POP2',     'POP 大賽特典系列 2',                'POP 大赛特典系列 2'),
        ('PTCG-EN-POP3',     'POP 大賽特典系列 3',                'POP 大赛特典系列 3'),
        ('PTCG-EN-POP4',     'POP 大賽特典系列 4',                'POP 大赛特典系列 4'),
        ('PTCG-EN-POP5',     'POP 大賽特典系列 5',                'POP 大赛特典系列 5'),
        ('PTCG-EN-POP6',     'POP 大賽特典系列 6',                'POP 大赛特典系列 6'),
        ('PTCG-EN-POP7',     'POP 大賽特典系列 7',                'POP 大赛特典系列 7'),
        ('PTCG-EN-POP8',     'POP 大賽特典系列 8',                'POP 大赛特典系列 8'),
        ('PTCG-EN-POP9',     'POP 大賽特典系列 9',                'POP 大赛特典系列 9'),
        ('PTCG-EN-POR',      '超級進化03：完美秩序',              '超级进化03：完美秩序'),
        ('PTCG-EN-RUM',      '寶可夢大亂戰系列',                  '宝可梦大乱战系列'),
        ('PTCG-EN-SAMPLE',   'e-Reader 樣本卡系列',               'e-Reader 样本卡系列'),
        ('PTCG-EN-SHF-2',    '閃耀命運：異色寶庫',                '闪耀命运：异色宝库'),
        ('PTCG-EN-SI-EN',    '南方群島紀念套組',                  '南方群岛纪念套组'),
        ('PTCG-EN-SIT-2',    '劍盾12：銀白風暴 訓練家畫廊',        '剑盾12：银白风暴 训练家画廊'),
        ('PTCG-EN-SM01',     '太陽＆月亮 基礎擴充包',              '太阳＆月亮 基础补充包'),
        ('PTCG-EN-SVE',      '朱＆紫 基本能量系列',                '朱＆紫 基本能量系列'),
        ('PTCG-EN-SWSH01',   '劍＆盾01：基礎擴充包',              '剑＆盾01：基础补充包'),
        ('PTCG-EN-SWSH09TG', '劍盾09：璀璨星辰 訓練家畫廊',        '剑盾09：璀璨星辰 训练家画廊'),
        ('PTCG-EN-TTBB',     '萬聖節搗蛋擴充包套組',              '万圣节捣蛋补充包套组'),
        ('PTCG-EN-TTBB23',   '萬聖節搗蛋擴充包套組 2023',         '万圣节捣蛋补充包套组 2023'),
        ('PTCG-EN-TTBB24',   '萬聖節搗蛋擴充包套組 2024',         '万圣节捣蛋补充包套组 2024'),
        ('PTCG-EN-XY',       'XY 基礎擴充包',                    'XY 基础补充包')
)
UPDATE catalog.sets s
SET
    set_name_tc = CASE
        WHEN EXISTS (
            SELECT 1 FROM admin_ops.manual_overrides mo
            WHERE mo.schema_name = 'catalog' AND mo.table_name = 'sets'
              AND mo.record_pk = s.set_id AND mo.field_name = 'set_name_tc'
        ) THEN s.set_name_tc
        ELSE b.tc_title
    END,
    set_name_sc = CASE
        WHEN s.set_name_sc IS NULL OR BTRIM(s.set_name_sc) = '' OR s.set_name_sc LIKE '%宝可梦系列 (%'
        THEN b.sc_title
        ELSE s.set_name_sc
    END,
    set_name_jp = CASE
        WHEN s.set_name_jp LIKE '%寶可夢系列 (%' THEN NULL
        ELSE s.set_name_jp
    END,
    updated_at = NOW()
FROM tc_backfill b
WHERE s.set_id = b.set_id;
