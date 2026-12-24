(function () {
  'use strict';

  const CFG = window.APP_CONFIG;
  if (!CFG || !window.supabase) {
    console.error('Missing APP_CONFIG or Supabase SDK.');
    return;
  }

  const sb = window.supabase.createClient(
    CFG.SUPABASE_URL,
    CFG.SUPABASE_PUBLISHABLE_KEY,
    {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true
      }
    }
  );

  // =========================================================================
  // 常數與配色
  // =========================================================================
  const CATEGORY_COLORS = {
    '食物': '#38bdf8',
    '飲料': '#2dd4bf',
    '生活用品': '#818cf8',
    '交通': '#fbbf24',
    '醫療': '#fb7185',
    '旅遊': '#a78bfa',
    '住宿': '#60a5fa',
    '稅金': '#f97316',
    '保險': '#34d399',
    '訂閱': '#c084fc',
    '雜費': '#94a3b8'
  };
  const FALLBACK_PALETTE = [
    '#38bdf8', '#10b981', '#f59e0b', '#f43f5e', '#a78bfa',
    '#2dd4bf', '#fb923c', '#818cf8', '#ec4899', '#84cc16', '#94a3b8'
  ];

  const TAB_META = {
    overview: { title: '先存再花總覽', subtitle: '預算監控與當月消費結構' },
    entry: { title: '快速補記與明細', subtitle: '智慧分類・自動歸屬 17 號帳期' },
    reconcile: { title: '信用卡差異對帳器', subtitle: '每月 17 號結帳・次月 2 號繳款' },
    recurring: { title: '固定支出管理', subtitle: '訂閱與保險自動預扣設定' }
  };

  const DEFAULT_ORDER_MAP = {};
  CFG.DEFAULT_EXPENSE_CATEGORIES.forEach((c) => {
    DEFAULT_ORDER_MAP[c.name] = c.sortOrder;
  });

  // =========================================================================
  // 台灣時間 (UTC+8) 與帳期計算工具
  // =========================================================================
  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function getTaiwanToday() {
    const now = new Date();
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Taipei',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(now);
    const map = {};
    parts.forEach((p) => {
      map[p.type] = p.value;
    });
    const year = Number(map.year);
    const month = Number(map.month);
    const day = Number(map.day);
    return {
      year,
      month,
      day,
      ym: `${map.year}-${map.month}`,
      iso: `${map.year}-${map.month}-${map.day}`
    };
  }

  function shiftMonth(ym, delta) {
    const [y, m] = ym.split('-').map(Number);
    const total = y * 12 + (m - 1) + delta;
    const ny = Math.floor(total / 12);
    const nm = ((total % 12) + 12) % 12;
    return `${String(ny).padStart(4, '0')}-${pad2(nm + 1)}`;
  }

  function getDaysInMonth(ym) {
    const [y, m] = ym.split('-').map(Number);
    return new Date(y, m, 0).getDate();
  }

  function calculateBillingMonth(txDateStr, paymentMethod, txType) {
    if (txType !== 'expense' || paymentMethod !== 'credit_card' || !txDateStr) {
      return null;
    }
    const clean = String(txDateStr).slice(0, 10);
    const [y, m, d] = clean.split('-').map(Number);
    if (!y || !m || !d) return null;
    const ym = `${String(y).padStart(4, '0')}-${pad2(m)}`;
    if (d <= CFG.CREDIT_CARD_CLOSING_DAY) {
      return ym;
    }
    return shiftMonth(ym, 1);
  }

  function getBillingCycleInfo(billingMonth, closingDay = CFG.CREDIT_CARD_CLOSING_DAY, dueDay = CFG.CREDIT_CARD_DUE_DAY) {
    const prevYm = shiftMonth(billingMonth, -1);
    const nextYm = shiftMonth(billingMonth, 1);
    const startIso = `${prevYm}-${pad2(closingDay + 1)}`;
    const endIso = `${billingMonth}-${pad2(closingDay)}`;
    const dueIso = `${nextYm}-${pad2(dueDay)}`;
    const shortStart = `${prevYm.slice(5)}/${pad2(closingDay + 1)}`;
    const shortEnd = `${billingMonth.slice(5)}/${pad2(closingDay)}`;
    return {
      startIso,
      endIso,
      dueIso,
      rangeFull: `${startIso.replace(/-/g, '/')} ~ ${endIso.replace(/-/g, '/')}`,
      rangeShort: `${shortStart} ~ ${shortEnd}`,
      dueFull: dueIso.replace(/-/g, '/')
    };
  }

  function formatMoney(amount, withSign = false) {
    const num = Math.round(Number(amount) || 0);
    const absStr = Math.abs(num).toLocaleString('zh-TW');
    if (withSign) {
      if (num > 0) return `+$${absStr}`;
      if (num < 0) return `-$${absStr}`;
      return '$0';
    }
    return num < 0 ? `-$${absStr}` : `$${absStr}`;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getCategoryColor(catName, index = 0) {
    return CATEGORY_COLORS[catName] || FALLBACK_PALETTE[index % FALLBACK_PALETTE.length];
  }

  const EXCLUDE_TRIP_STORAGE_KEY = 'finance_pwa_exclude_trip_budget';

  function loadExcludeTripPref() {
    try {
      const raw = window.localStorage.getItem(EXCLUDE_TRIP_STORAGE_KEY);
      if (raw === null) return true; // 預設開啟：日常預算排除旅遊花費
      return raw !== 'false';
    } catch (_e) {
      return true;
    }
  }

  function saveExcludeTripPref(val) {
    try {
      window.localStorage.setItem(EXCLUDE_TRIP_STORAGE_KEY, val ? 'true' : 'false');
    } catch (_e) {
      // ignore storage errors in restricted browsing modes
    }
  }

  function getSixMonthSequence(endYm) {
    const months = [];
    for (let offset = -5; offset <= 0; offset += 1) {
      months.push(shiftMonth(endYm, offset));
    }
    return months;
  }

  function formatCompactTwd(val) {
    const num = Number(val) || 0;
    const abs = Math.abs(num);
    const sign = num < 0 ? '-' : '';
    if (abs >= 10000) {
      const k = Math.round((abs / 1000) * 10) / 10;
      return `${sign}$${k}k`;
    }
    if (abs >= 1000) {
      const k = Math.round((abs / 1000) * 10) / 10;
      return `${sign}$${k}k`;
    }
    return `${sign}$${abs}`;
  }

  // =========================================================================
  // 應用程式狀態
  // =========================================================================
  const todayTw = getTaiwanToday();

  const state = {
    session: null,
    activeTab: 'overview',
    overviewMonth: todayTw.ym,
    reconcileMonth: calculateBillingMonth(todayTw.iso, 'credit_card', 'expense') || todayTw.ym,

    // 動態載入之分類與關鍵字（對齊 stock-tracker）
    expenseCategories: CFG.DEFAULT_EXPENSE_CATEGORIES.map((c) => ({
      name: c.name,
      keywords: c.keywords.split(',').map((k) => k.trim()).filter(Boolean),
      sortOrder: c.sortOrder
    })),

    // 資料快取
    savingsGoal: null,
    sixMonthTransactions: [],
    overviewTransactions: [],
    recentTransactions: [],
    tripTransactions: [],
    recurringExpenses: [],
    reconcileStatement: null,
    reconcileTransactions: [],

    // 表單與篩選狀態
    entryType: 'expense',
    entryCategory: '食物',
    entryCategoryManual: false,
    entryPaymentMethod: 'credit_card',
    recentFilter: 'all',
    tripFilter: 'all',
    reconcileFilter: 'all',
    excludeTripFromBudget: loadExcludeTripPref(),
    goalModalAutoSync: false,
    goalModalSavedBudget: 0,

    chartInstance: null,
    trendChartInstance: null,
    isLoading: false
  };

  // =========================================================================
  // 分類關鍵字比對引擎（與 stock-tracker/app/ledger.py 優先序一致）
  // =========================================================================
  function getCategoryMatchPriority(cat) {
    const name = cat.name || '';
    const order = Number(cat.sortOrder) || 100;
    if (name === '飲料') return [0, 10, name];
    if (name === '住宿') return [0, 20, name];
    if (name === '食物') return [2, 10, name];
    if (name === '旅遊') return [2, 20, name];
    if (name === CFG.DEFAULT_FALLBACK_CATEGORY) return [9, 999, name];
    return [1, order, name];
  }

  function comparePriority(a, b) {
    const pa = getCategoryMatchPriority(a);
    const pb = getCategoryMatchPriority(b);
    if (pa[0] !== pb[0]) return pa[0] - pb[0];
    if (pa[1] !== pb[1]) return pa[1] - pb[1];
    return pa[2].localeCompare(pb[2], 'zh-Hant');
  }

  function inferExpenseCategory(text) {
    const cleaned = String(text || '').trim();
    if (!cleaned) return null;

    // 1. 精準命中分類名稱
    for (const cat of state.expenseCategories) {
      if (cleaned === cat.name) return cat.name;
    }

    // 2. 依優先序進行關鍵字比對（飲料 > 食物、住宿 > 旅遊、雜費墊底）
    const lowered = cleaned.toLowerCase();
    const ordered = [...state.expenseCategories].sort(comparePriority);
    for (const cat of ordered) {
      for (const kw of cat.keywords) {
        if (kw && lowered.includes(kw.toLowerCase())) {
          return cat.name;
        }
      }
    }
    return null;
  }

  function inferIncomeCategory(text) {
    const cleaned = String(text || '').trim();
    if (!cleaned) return null;
    if (['薪水', '薪資', '底薪', '加班費'].some((kw) => cleaned.includes(kw))) return '薪資';
    if (['獎金', '年終'].some((kw) => cleaned.includes(kw))) return '獎金';
    if (['股息', '配息', '利息'].some((kw) => cleaned.includes(kw))) return '股息';
    if (['兼職', '副業', '接案'].some((kw) => cleaned.includes(kw))) return '兼職副業';
    if (['紅包', '退稅', '收入'].some((kw) => cleaned.includes(kw))) return '其他收入';
    return null;
  }

  // =========================================================================
  // Toast 與 Modal 控制
  // =========================================================================
  function showToast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    const el = document.createElement('div');
    const palette = {
      success: 'bg-emerald-500/95 text-slate-950 border-emerald-300/60',
      error: 'bg-rose-500/95 text-white border-rose-300/60',
      warning: 'bg-amber-400/95 text-slate-950 border-amber-200/60',
      info: 'bg-slate-800/95 text-slate-100 border-slate-600/70'
    };
    el.className = `toast-enter pointer-events-auto max-w-sm px-4 py-2.5 rounded-2xl border shadow-xl text-xs font-semibold tracking-wide ${palette[type] || palette.info}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.style.transition = 'opacity 0.25s ease, transform 0.25s ease';
      el.style.opacity = '0';
      el.style.transform = 'translateY(6px)';
      setTimeout(() => el.remove(), 260);
    }, 2600);
  }

  function openModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.remove('hidden');
  }

  function closeModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.add('hidden');
  }

  // =========================================================================
  // Supabase 資料載入函式
  // =========================================================================
  async function loadCategoryKeywords() {
    const { data, error } = await sb
      .from('category_keywords')
      .select('id, keyword, category');

    if (error) {
      console.warn('載入 category_keywords 失敗，改用預設分類：', error.message);
      return;
    }

    const rows = data || [];
    if (rows.length === 0) {
      state.expenseCategories = CFG.DEFAULT_EXPENSE_CATEGORIES.map((c) => ({
        name: c.name,
        keywords: c.keywords.split(',').map((k) => k.trim()).filter(Boolean),
        sortOrder: c.sortOrder
      }));
      return;
    }

    // 保留預設 11 大分類順序，並將 Supabase 關鍵字動態合併進來（含使用者新增的自訂分類）
    const grouped = new Map();
    CFG.DEFAULT_EXPENSE_CATEGORIES.forEach((c) => {
      grouped.set(c.name, []);
    });

    rows.forEach((r) => {
      const cat = String(r.category || '').trim();
      const kw = String(r.keyword || '').trim();
      if (!cat) return;
      if (!grouped.has(cat)) grouped.set(cat, []);
      if (kw && !grouped.get(cat).includes(kw)) {
        grouped.get(cat).push(kw);
      }
    });

    if (!grouped.has(CFG.DEFAULT_FALLBACK_CATEGORY)) {
      grouped.set(CFG.DEFAULT_FALLBACK_CATEGORY, []);
    }

    const list = [];
    grouped.forEach((kwList, name) => {
      // 若該標準分類在資料庫尚無關鍵字，不補塞舊關鍵字以外的雜訊，僅確保選項完整呈現
      list.push({
        name,
        keywords: kwList,
        sortOrder: DEFAULT_ORDER_MAP[name] ?? 105
      });
    });

    list.sort((a, b) => {
      if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
      return a.name.localeCompare(b.name, 'zh-Hant');
    });
    state.expenseCategories = list;
  }

  async function loadRecurringExpenses() {
    const { data, error } = await sb
      .from('recurring_expenses')
      .select('*')
      .order('day_of_month', { ascending: true })
      .order('name', { ascending: true });

    if (error) throw error;
    state.recurringExpenses = (data || []).map((r) => ({
      ...r,
      amount: Math.round(Number(r.amount) || 0),
      day_of_month: Number(r.day_of_month) || 1,
      is_active: Boolean(r.is_active)
    }));
  }

  async function loadOverviewData() {
    const ym = state.overviewMonth;
    const months = getSixMonthSequence(ym);
    const startDate = `${months[0]}-01`;
    const lastDay = getDaysInMonth(ym);
    const endDate = `${ym}-${pad2(lastDay)}`;

    // 以單次查詢抓回「所選月份往前推算 6 個月」之所有交易紀錄，前端再依月分組
    const [goalRes, txRes] = await Promise.all([
      sb.from('savings_goals').select('*').eq('month', ym).maybeSingle(),
      sb
        .from('transactions')
        .select('*')
        .gte('tx_date', startDate)
        .lte('tx_date', endDate)
        .order('tx_date', { ascending: false })
        .order('created_at', { ascending: false })
    ]);

    if (goalRes.error) throw goalRes.error;
    if (txRes.error) throw txRes.error;

    state.savingsGoal = goalRes.data
      ? {
          ...goalRes.data,
          auto_sync_income: Boolean(goalRes.data.auto_sync_income)
        }
      : {
          month: ym,
          monthly_income: 0,
          target_saving: 0,
          monthly_budget: 0,
          auto_sync_income: false
        };
    state.sixMonthTransactions = (txRes.data || []).map(normalizeTx);
    state.overviewTransactions = state.sixMonthTransactions.filter((t) =>
      t.tx_date.startsWith(ym)
    );
  }

  async function loadRecentTransactions() {
    const { data, error } = await sb
      .from('transactions')
      .select('*')
      .order('tx_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(60);

    if (error) throw error;
    state.recentTransactions = (data || []).map(normalizeTx);
  }

  async function loadTripTransactions() {
    const { data, error } = await sb
      .from('transactions')
      .select('*')
      .not('trip_tag', 'is', null)
      .neq('trip_tag', '')
      .order('tx_date', { ascending: false })
      .order('created_at', { ascending: false });

    if (error) throw error;
    state.tripTransactions = (data || []).map(normalizeTx);
  }

  async function loadReconcileData() {
    const bm = state.reconcileMonth;
    const [stmtRes, txRes] = await Promise.all([
      sb
        .from('credit_card_statements')
        .select('*')
        .eq('billing_month', bm)
        .maybeSingle(),
      sb
        .from('transactions')
        .select('*')
        .eq('payment_method', 'credit_card')
        .eq('billing_month', bm)
        .order('tx_date', { ascending: false })
        .order('created_at', { ascending: false })
    ]);

    if (stmtRes.error) throw stmtRes.error;
    if (txRes.error) throw txRes.error;

    state.reconcileStatement = stmtRes.data || null;
    state.reconcileTransactions = (txRes.data || []).map(normalizeTx);
  }

  function normalizeTx(row) {
    const cleanTripTag = row.trip_tag ? String(row.trip_tag).trim() : '';
    return {
      ...row,
      amount: Math.round(Number(row.amount) || 0),
      tx_date: String(row.tx_date || '').slice(0, 10),
      item: String(row.item || '').trim(),
      note: String(row.note || '').trim(),
      trip_tag: cleanTripTag || null,
      is_reconciled: Boolean(row.is_reconciled)
    };
  }

  function getHistoricalTripTags(includeDefault = true) {
    const seen = new Set();
    const tags = [];
    if (includeDefault) {
      seen.add('旅遊');
      tags.push('旅遊');
    }
    state.tripTransactions.forEach((tx) => {
      if (tx.trip_tag && !seen.has(tx.trip_tag)) {
        seen.add(tx.trip_tag);
        tags.push(tx.trip_tag);
      }
    });
    return tags;
  }

  async function refreshAllData(showSpinner = true) {
    if (state.isLoading) return;
    state.isLoading = true;
    const icon = document.getElementById('refresh-icon');
    if (showSpinner && icon) icon.classList.add('animate-spin');

    try {
      await Promise.all([
        loadCategoryKeywords(),
        loadRecurringExpenses(),
        loadOverviewData(),
        loadRecentTransactions(),
        loadTripTransactions(),
        loadReconcileData()
      ]);
      renderAll();
    } catch (err) {
      console.error('同步失敗：', err);
      showToast(`資料同步失敗：${err.message || err}`, 'error');
    } finally {
      state.isLoading = false;
      if (icon) icon.classList.remove('animate-spin');
    }
  }

  // =========================================================================
  // 渲染：分頁一（總覽與「先存再花」存款監控）
  // =========================================================================
  function getOverviewMonthIncome() {
    return state.overviewTransactions
      .filter((t) => t.type === 'income')
      .reduce((sum, t) => sum + t.amount, 0);
  }

  function renderOverview() {
    const ym = state.overviewMonth;
    document.getElementById('overview-month-label').textContent = ym;

    const goal = state.savingsGoal || {
      monthly_budget: 0,
      target_saving: 0,
      monthly_income: 0,
      auto_sync_income: false
    };
    const savedBudget = Math.round(Number(goal.monthly_budget) || 0);
    const targetSaving = Math.round(Number(goal.target_saving) || 0);
    const autoSyncIncome = Boolean(goal.auto_sync_income);

    // 啟用中的固定支出總和
    const activeFixedTotal = state.recurringExpenses
      .filter((r) => r.is_active)
      .reduce((sum, r) => sum + r.amount, 0);

    // 當月消費支出、收入與旅遊隔離統計
    const monthExpenses = state.overviewTransactions.filter((t) => t.type === 'expense');
    const nonRecurringExpenses = monthExpenses.filter((t) => !t.recurring_ref);
    const excludedTripAmount = nonRecurringExpenses
      .filter((t) => Boolean(t.trip_tag))
      .reduce((sum, t) => sum + t.amount, 0);

    // 本月其他已花費：排除已透過 recurring_ref 自動入帳的固定支出；若開啟旅遊隔離再扣除含 trip_tag 消費
    const otherSpent = state.excludeTripFromBudget
      ? nonRecurringExpenses
          .filter((t) => !t.trip_tag)
          .reduce((sum, t) => sum + t.amount, 0)
      : nonRecurringExpenses.reduce((sum, t) => sum + t.amount, 0);

    const allMonthExpense = monthExpenses.reduce((sum, t) => sum + t.amount, 0);
    const allMonthIncome = getOverviewMonthIncome();

    // 自動連動本月實際收入：若開啟且當月有入帳收入則套用實際收入，否則優雅退回預設預算
    const isUsingAutoIncome = autoSyncIncome && allMonthIncome > 0;
    const isFallbackBudget = autoSyncIncome && allMonthIncome <= 0;
    const effectiveBudget = isUsingAutoIncome ? allMonthIncome : savedBudget;

    const spendablePool = effectiveBudget - targetSaving - activeFixedTotal;
    const remaining = spendablePool - otherSpent;

    // 計算當月剩餘天數（台灣時間）
    const nowTw = getTaiwanToday();
    const totalDays = getDaysInMonth(ym);
    let remainingDays = totalDays;
    let daysLabel = `全月共 ${totalDays} 天`;
    if (ym === nowTw.ym) {
      remainingDays = Math.max(1, totalDays - nowTw.day + 1);
      daysLabel = `本月剩餘 ${remainingDays} 天（含今日）`;
    } else if (ym < nowTw.ym) {
      remainingDays = 0;
      daysLabel = '該月份已結束';
    }

    const dailyAvg = remainingDays > 0 ? Math.floor(remaining / remainingDays) : 0;

    // 狀態判定：低於 20% 轉黃、超支轉紅
    const badgeEl = document.getElementById('budget-status-badge');
    const remEl = document.getElementById('overview-remaining');
    const dailyEl = document.getElementById('overview-daily-avg');
    const barEl = document.getElementById('overview-progress-bar');
    const pctEl = document.getElementById('overview-progress-label');
    const allowanceBox = document.getElementById('daily-allowance-box');

    let ratio = 0;
    if (effectiveBudget <= 0) {
      badgeEl.textContent = '尚未設定預算';
      badgeEl.className = 'text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-700/70 text-slate-300 border border-slate-600/60';
      remEl.className = 'text-3xl sm:text-4xl font-extrabold tabular-nums tracking-tight text-slate-300 mt-1';
      dailyEl.className = 'text-xl font-bold tabular-nums text-slate-300';
      barEl.className = 'h-full rounded-full bg-slate-600 transition-all duration-300';
      barEl.style.width = '0%';
      pctEl.textContent = '請點「編輯目標」設定';
      allowanceBox.className = 'flex items-center justify-between rounded-2xl px-4 py-3 bg-slate-900/80 border border-slate-700/60';
    } else if (remaining < 0) {
      badgeEl.textContent = '已超支';
      badgeEl.className = 'text-[11px] font-semibold px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-300 border border-rose-500/40';
      remEl.className = 'text-3xl sm:text-4xl font-extrabold tabular-nums tracking-tight text-rose-400 mt-1';
      dailyEl.className = 'text-xl font-bold tabular-nums text-rose-400';
      barEl.className = 'h-full rounded-full bg-gradient-to-r from-rose-500 to-red-500 transition-all duration-300';
      barEl.style.width = '100%';
      pctEl.textContent = `超支 ${formatMoney(Math.abs(remaining))}`;
      allowanceBox.className = 'flex items-center justify-between rounded-2xl px-4 py-3 bg-rose-500/10 border border-rose-500/35';
    } else {
      ratio = spendablePool > 0 ? remaining / spendablePool : 0;
      const clampedPct = Math.max(0, Math.min(100, Math.round(ratio * 1000) / 10));
      if (ratio < 0.2) {
        badgeEl.textContent = '警戒 < 20%';
        badgeEl.className = 'text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/40';
        remEl.className = 'text-3xl sm:text-4xl font-extrabold tabular-nums tracking-tight text-amber-300 mt-1';
        dailyEl.className = 'text-xl font-bold tabular-nums text-amber-300';
        barEl.className = 'h-full rounded-full bg-gradient-to-r from-amber-400 to-yellow-400 transition-all duration-300';
        allowanceBox.className = 'flex items-center justify-between rounded-2xl px-4 py-3 bg-amber-500/10 border border-amber-500/35';
      } else {
        badgeEl.textContent = '健康進度';
        badgeEl.className = 'text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/35';
        remEl.className = 'text-3xl sm:text-4xl font-extrabold tabular-nums tracking-tight text-white mt-1';
        dailyEl.className = 'text-xl font-bold tabular-nums text-emerald-400';
        barEl.className = 'h-full rounded-full bg-gradient-to-r from-sky-400 to-emerald-400 transition-all duration-300';
        allowanceBox.className = 'flex items-center justify-between rounded-2xl px-4 py-3 bg-slate-900/80 border border-slate-700/60';
      }
      barEl.style.width = `${clampedPct}%`;
      pctEl.textContent = `剩餘 ${clampedPct}%`;
    }

    remEl.textContent = formatMoney(remaining);
    dailyEl.textContent = remainingDays > 0 ? formatMoney(dailyAvg) : '--';
    document.getElementById('overview-days-left').textContent = daysLabel;
    document.getElementById('overview-budget').textContent = formatMoney(effectiveBudget);
    document.getElementById('overview-budget-mode-badge').classList.toggle('hidden', !isUsingAutoIncome);
    document.getElementById('overview-budget-fallback-hint').classList.toggle('hidden', !isFallbackBudget);

    document.getElementById('overview-target-saving').textContent = formatMoney(targetSaving);
    document.getElementById('overview-fixed-total').textContent = formatMoney(activeFixedTotal);
    document.getElementById('overview-other-spent').textContent = formatMoney(otherSpent);

    const excludedHintEl = document.getElementById('overview-excluded-trip-hint');
    if (state.excludeTripFromBudget && excludedTripAmount > 0) {
      excludedHintEl.textContent = `已排除旅遊 ${formatMoney(excludedTripAmount)}`;
      excludedHintEl.classList.remove('hidden');
    } else {
      excludedHintEl.classList.add('hidden');
    }

    document
      .getElementById('overview-exclude-trip-switch')
      .setAttribute('aria-checked', state.excludeTripFromBudget ? 'true' : 'false');

    document.getElementById('overview-all-expense').textContent = formatMoney(allMonthExpense);
    document.getElementById('overview-total-income').textContent = formatMoney(allMonthIncome);

    // 1. 本月投資達成率小卡片
    renderInvestProgress(targetSaving);

    // 2. 圓餅圖與各分類佔比
    renderCategoryChart(monthExpenses, allMonthExpense);

    // 3. 近 6 個月收支與儲蓄率趨勢圖
    renderSixMonthTrendChart();

    // 4. 旅遊花費統計小卡片
    renderTripStats();
  }

  function renderInvestProgress(targetSaving) {
    // 沿用既有「轉入股市」判斷邏輯（type === 'invest_transfer' 或 category === '轉入股市'）
    const investedTotal = state.overviewTransactions
      .filter((t) => t.type === 'invest_transfer' || t.category === '轉入股市')
      .reduce((sum, t) => sum + t.amount, 0);

    const subEl = document.getElementById('invest-progress-sub');
    const badgeEl = document.getElementById('invest-status-badge');
    const barEl = document.getElementById('invest-progress-bar');
    const rateEl = document.getElementById('invest-rate-text');
    const gapEl = document.getElementById('invest-gap-text');

    subEl.textContent = `已轉入 ${formatMoney(investedTotal)} / 目標 ${formatMoney(targetSaving)}`;

    if (targetSaving <= 0) {
      badgeEl.textContent = '未設目標';
      badgeEl.className = 'text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-slate-700/70 text-slate-300 border border-slate-600/60 shrink-0';
      barEl.className = 'h-full rounded-full bg-slate-600 transition-all duration-300';
      barEl.style.width = '0%';
      rateEl.textContent = '--%';
      gapEl.textContent = '請於「編輯目標」設定目標存款';
      gapEl.className = 'text-slate-400';
      return;
    }

    const rawRate = (investedTotal / targetSaving) * 100;
    const displayRate = Math.round(rawRate * 10) / 10;
    const barPct = Math.max(0, Math.min(100, displayRate));
    const achieved = investedTotal >= targetSaving;

    rateEl.textContent = `${displayRate}%`;
    barEl.style.width = `${barPct}%`;

    if (achieved) {
      const surplus = investedTotal - targetSaving;
      badgeEl.textContent = '已達標 ✓';
      badgeEl.className = 'text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/45 shrink-0';
      barEl.className = 'h-full rounded-full bg-gradient-to-r from-emerald-400 to-teal-300 transition-all duration-300';
      gapEl.textContent = surplus > 0 ? `已達標！超額 +${formatMoney(surplus)}` : '已達成當月目標！';
      gapEl.className = 'text-emerald-400 font-semibold';
    } else {
      const gap = targetSaving - investedTotal;
      badgeEl.textContent = '進行中';
      badgeEl.className = 'text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-sky-500/15 text-sky-300 border border-sky-500/35 shrink-0';
      barEl.className = 'h-full rounded-full bg-gradient-to-r from-indigo-400 to-sky-400 transition-all duration-300';
      gapEl.textContent = `距目標還差 ${formatMoney(gap)}`;
      gapEl.className = 'text-amber-300 font-medium';
    }
  }

  function renderSixMonthTrendChart() {
    const months = getSixMonthSequence(state.overviewMonth);
    const rangeEl = document.getElementById('trend-range-label');
    const avgEl = document.getElementById('trend-avg-rate');
    const wrapperEl = document.getElementById('trend-chart-wrapper');
    const emptyEl = document.getElementById('trend-chart-empty');

    rangeEl.textContent = `${months[0]} ~ ${months[months.length - 1]}`;

    const buckets = new Map();
    months.forEach((m) => {
      buckets.set(m, { month: m, income: 0, expense: 0 });
    });

    state.sixMonthTransactions.forEach((tx) => {
      const ym = tx.tx_date.slice(0, 7);
      const b = buckets.get(ym);
      if (!b) return;
      if (tx.type === 'income') {
        b.income += tx.amount;
      } else if (tx.type === 'expense') {
        // 僅計入消費支出，排除轉入股市 (invest_transfer)
        b.expense += tx.amount;
      }
    });

    const rows = months.map((m) => {
      const b = buckets.get(m);
      const rate = b.income > 0 ? Math.round(((b.income - b.expense) / b.income) * 1000) / 10 : 0;
      return { ...b, savingsRate: rate };
    });

    const hasAnyData = rows.some((r) => r.income > 0 || r.expense > 0);
    const totalIncome6m = rows.reduce((s, r) => s + r.income, 0);
    const totalExpense6m = rows.reduce((s, r) => s + r.expense, 0);
    const overallRate =
      totalIncome6m > 0
        ? Math.round(((totalIncome6m - totalExpense6m) / totalIncome6m) * 1000) / 10
        : 0;
    avgEl.textContent = `6月儲蓄率 ${overallRate}%`;

    if (!hasAnyData) {
      wrapperEl.classList.add('hidden');
      emptyEl.classList.remove('hidden');
      if (state.trendChartInstance) {
        state.trendChartInstance.destroy();
        state.trendChartInstance = null;
      }
      return;
    }

    wrapperEl.classList.remove('hidden');
    emptyEl.classList.add('hidden');

    const spansTwoYears = months[0].slice(0, 4) !== months[months.length - 1].slice(0, 4);
    const labels = months.map((m) =>
      spansTwoYears ? `${m.slice(2, 4)}/${Number(m.slice(5))}` : `${Number(m.slice(5))}月`
    );

    const ctx = document.getElementById('trend-chart').getContext('2d');
    if (state.trendChartInstance) {
      state.trendChartInstance.destroy();
    }

    state.trendChartInstance = new Chart(ctx, {
      data: {
        labels,
        datasets: [
          {
            type: 'bar',
            label: '總收入',
            data: rows.map((r) => r.income),
            yAxisID: 'y',
            backgroundColor: 'rgba(16, 185, 129, 0.72)',
            borderColor: '#10b981',
            borderWidth: 1,
            borderRadius: 5,
            maxBarThickness: 18,
            order: 2
          },
          {
            type: 'bar',
            label: '總消費',
            data: rows.map((r) => r.expense),
            yAxisID: 'y',
            backgroundColor: 'rgba(244, 63, 94, 0.72)',
            borderColor: '#f43f5e',
            borderWidth: 1,
            borderRadius: 5,
            maxBarThickness: 18,
            order: 2
          },
          {
            type: 'line',
            label: '儲蓄率 %',
            data: rows.map((r) => r.savingsRate),
            yAxisID: 'y1',
            borderColor: '#38bdf8',
            backgroundColor: 'rgba(56, 189, 248, 0.2)',
            pointBackgroundColor: '#38bdf8',
            pointBorderColor: '#0f172a',
            pointBorderWidth: 1.5,
            pointRadius: 3.5,
            pointHoverRadius: 5,
            borderWidth: 2.5,
            tension: 0.32,
            order: 1
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: {
          mode: 'index',
          intersect: false
        },
        plugins: {
          legend: {
            position: 'top',
            align: 'end',
            labels: {
              color: '#cbd5e1',
              boxWidth: 10,
              boxHeight: 10,
              padding: 10,
              font: { size: 11 }
            }
          },
          tooltip: {
            backgroundColor: '#0f172a',
            borderColor: 'rgba(148,163,184,0.32)',
            borderWidth: 1,
            titleColor: '#f8fafc',
            bodyColor: '#cbd5e1',
            padding: 10,
            titleFont: { size: 12 },
            bodyFont: { size: 11 },
            callbacks: {
              title(items) {
                const idx = items[0]?.dataIndex ?? 0;
                return rows[idx]?.month || '';
              },
              label(context) {
                const dsLabel = context.dataset.label || '';
                const val = context.parsed.y;
                if (context.dataset.yAxisID === 'y1') {
                  return ` ${dsLabel}: ${val}%`;
                }
                return ` ${dsLabel}: ${formatMoney(val)}`;
              },
              afterBody(items) {
                const idx = items[0]?.dataIndex ?? 0;
                const r = rows[idx];
                if (!r) return '';
                return ` 淨儲蓄: ${formatMoney(r.income - r.expense, true)}`;
              }
            }
          }
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: {
              color: '#94a3b8',
              font: { size: 10 }
            }
          },
          y: {
            position: 'left',
            beginAtZero: true,
            grid: {
              color: 'rgba(148, 163, 184, 0.1)'
            },
            ticks: {
              color: '#94a3b8',
              font: { size: 10 },
              maxTicksLimit: 5,
              callback(value) {
                return formatCompactTwd(value);
              }
            }
          },
          y1: {
            position: 'right',
            suggestedMin: 0,
            suggestedMax: 100,
            grid: {
              drawOnChartArea: false
            },
            ticks: {
              color: '#38bdf8',
              font: { size: 10 },
              maxTicksLimit: 5,
              callback(value) {
                return `${value}%`;
              }
            }
          }
        }
      }
    });
  }

  function renderTripStats() {
    const listEl = document.getElementById('trip-stats-list');
    const totalEl = document.getElementById('trip-stats-total');

    const map = new Map();
    state.tripTransactions.forEach((tx) => {
      if (tx.type !== 'expense' || !tx.trip_tag) return;
      if (!map.has(tx.trip_tag)) {
        map.set(tx.trip_tag, {
          tag: tx.trip_tag,
          amount: 0,
          count: 0,
          minDate: tx.tx_date,
          maxDate: tx.tx_date
        });
      }
      const g = map.get(tx.trip_tag);
      g.amount += tx.amount;
      g.count += 1;
      if (tx.tx_date < g.minDate) g.minDate = tx.tx_date;
      if (tx.tx_date > g.maxDate) g.maxDate = tx.tx_date;
    });

    const groups = Array.from(map.values()).sort(
      (a, b) => b.maxDate.localeCompare(a.maxDate) || b.amount - a.amount
    );

    const grandTotal = groups.reduce((s, g) => s + g.amount, 0);
    totalEl.textContent = formatMoney(grandTotal);

    if (groups.length === 0) {
      listEl.innerHTML = `<div class="py-6 text-center text-xs text-slate-500">尚無旅遊標籤消費紀錄，可於「補記」加上旅程標籤</div>`;
      return;
    }

    listEl.innerHTML = groups
      .map((g) => {
        const rangeStr =
          g.minDate === g.maxDate
            ? g.minDate.replace(/-/g, '/')
            : `${g.minDate.replace(/-/g, '/')} ~ ${g.maxDate.slice(5).replace(/-/g, '/')}`;
        return `
          <button
            type="button"
            data-jump-trip-tag="${escapeHtml(g.tag)}"
            class="w-full text-left sub-tile p-3 flex items-center justify-between gap-3 hover:border-violet-400/50 active:scale-[0.99] transition"
          >
            <div class="min-w-0 flex-1 space-y-1">
              <div class="flex items-center gap-2">
                <span class="trip-badge text-[11px] px-2 py-0.5 rounded-full font-semibold truncate">✈️ ${escapeHtml(g.tag)}</span>
                <span class="text-[11px] text-slate-400 shrink-0">${g.count} 筆</span>
              </div>
              <div class="text-[11px] text-slate-500 tabular-nums">${escapeHtml(rangeStr)}</div>
            </div>
            <div class="text-right shrink-0">
              <div class="text-sm font-extrabold tabular-nums text-white">${formatMoney(g.amount)}</div>
              <div class="text-[10px] text-cyan-300 mt-0.5">查看明細 →</div>
            </div>
          </button>
        `;
      })
      .join('');
  }

  function renderCategoryChart(monthExpenses, totalExpense) {
    const countEl = document.getElementById('overview-chart-count');
    const wrapperEl = document.getElementById('chart-wrapper');
    const emptyEl = document.getElementById('chart-empty');
    const listEl = document.getElementById('category-breakdown-list');
    const centerTotalEl = document.getElementById('chart-center-total');

    countEl.textContent = `${monthExpenses.length} 筆`;
    centerTotalEl.textContent = formatMoney(totalExpense);

    if (monthExpenses.length === 0 || totalExpense <= 0) {
      wrapperEl.classList.add('hidden');
      emptyEl.classList.remove('hidden');
      listEl.innerHTML = '';
      if (state.chartInstance) {
        state.chartInstance.destroy();
        state.chartInstance = null;
      }
      return;
    }

    wrapperEl.classList.remove('hidden');
    emptyEl.classList.add('hidden');

    const bucketMap = new Map();
    monthExpenses.forEach((tx) => {
      const cat = tx.category || CFG.DEFAULT_FALLBACK_CATEGORY;
      if (!bucketMap.has(cat)) {
        bucketMap.set(cat, { category: cat, amount: 0, count: 0 });
      }
      const b = bucketMap.get(cat);
      b.amount += tx.amount;
      b.count += 1;
    });

    const items = Array.from(bucketMap.values()).sort(
      (a, b) => b.amount - a.amount || a.category.localeCompare(b.category, 'zh-Hant')
    );

    const labels = items.map((i) => i.category);
    const values = items.map((i) => i.amount);
    const colors = items.map((i, idx) => getCategoryColor(i.category, idx));

    const ctx = document.getElementById('category-chart').getContext('2d');
    if (state.chartInstance) {
      state.chartInstance.destroy();
    }
    state.chartInstance = new Chart(ctx, {
      type: 'doughnut',
      data: {
        labels,
        datasets: [
          {
            data: values,
            backgroundColor: colors,
            borderColor: '#0f172a',
            borderWidth: 2,
            hoverOffset: 6
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: true,
        cutout: '66%',
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: '#0f172a',
            borderColor: 'rgba(148,163,184,0.3)',
            borderWidth: 1,
            titleColor: '#f8fafc',
            bodyColor: '#cbd5e1',
            padding: 10,
            callbacks: {
              label(context) {
                const val = context.parsed;
                const pct = ((val / totalExpense) * 100).toFixed(1);
                return ` ${context.label}: ${formatMoney(val)} (${pct}%)`;
              }
            }
          }
        }
      }
    });

    listEl.innerHTML = items
      .map((item, idx) => {
        const pct = ((item.amount / totalExpense) * 100).toFixed(1);
        const color = getCategoryColor(item.category, idx);
        return `
          <div class="sub-tile px-3 py-2.5 flex items-center justify-between gap-3">
            <div class="flex items-center gap-2.5 min-w-0">
              <span class="w-3 h-3 rounded-full shrink-0" style="background:${color}"></span>
              <span class="text-xs font-semibold text-slate-100 truncate">${escapeHtml(item.category)}</span>
              <span class="text-[11px] text-slate-500 shrink-0">${item.count} 筆</span>
            </div>
            <div class="flex items-center gap-2.5 shrink-0 tabular-nums">
              <span class="text-xs font-bold text-white">${formatMoney(item.amount)}</span>
              <span class="text-[11px] font-semibold text-slate-400 w-11 text-right">${pct}%</span>
            </div>
          </div>
        `;
      })
      .join('');
  }

  // =========================================================================
  // 渲染：分頁二（快速補記與近期明細）
  // =========================================================================
  function getCurrentEntryCategories() {
    if (state.entryType === 'income') {
      return CFG.INCOME_CATEGORIES;
    }
    return state.expenseCategories.map((c) => c.name);
  }

  function renderEntryCategoryGrid() {
    const grid = document.getElementById('entry-category-grid');
    const cats = getCurrentEntryCategories();
    if (!cats.includes(state.entryCategory)) {
      state.entryCategory = cats[0] || CFG.DEFAULT_FALLBACK_CATEGORY;
    }
    document.getElementById('entry-selected-cat-text').textContent = state.entryCategory;

    grid.innerHTML = cats
      .map((cat) => {
        const active = cat === state.entryCategory ? 'active' : '';
        return `
          <button
            type="button"
            data-entry-cat="${escapeHtml(cat)}"
            class="cat-chip ${active} py-2 px-1.5 rounded-xl text-xs font-semibold truncate text-center"
          >
            ${escapeHtml(cat)}
          </button>
        `;
      })
      .join('');
  }

  function renderEntryPaymentUI() {
    const pmSection = document.getElementById('entry-payment-section');
    const cardBtn = document.getElementById('entry-pm-card');
    const cashBtn = document.getElementById('entry-pm-cash');
    const billingPreview = document.getElementById('entry-billing-preview');
    const billingText = document.getElementById('entry-billing-month-text');

    if (state.entryType === 'income') {
      pmSection.classList.add('hidden');
      return;
    }
    pmSection.classList.remove('hidden');

    if (state.entryPaymentMethod === 'credit_card') {
      cardBtn.className = 'py-2.5 px-3 rounded-xl text-xs font-semibold border transition flex items-center justify-center gap-1.5 bg-sky-500/20 border-sky-400/60 text-sky-200';
      cashBtn.className = 'py-2.5 px-3 rounded-xl text-xs font-semibold border transition flex items-center justify-center gap-1.5 bg-slate-900/70 border-slate-700/70 text-slate-400';
      const dateVal = document.getElementById('entry-date').value || getTaiwanToday().iso;
      const bm = calculateBillingMonth(dateVal, 'credit_card', 'expense');
      if (bm) {
        const info = getBillingCycleInfo(bm);
        billingText.textContent = `${bm} 期（${info.rangeShort}）`;
        billingPreview.classList.remove('hidden');
      }
    } else {
      cardBtn.className = 'py-2.5 px-3 rounded-xl text-xs font-semibold border transition flex items-center justify-center gap-1.5 bg-slate-900/70 border-slate-700/70 text-slate-400';
      cashBtn.className = 'py-2.5 px-3 rounded-xl text-xs font-semibold border transition flex items-center justify-center gap-1.5 bg-emerald-500/20 border-emerald-400/60 text-emerald-200';
      billingPreview.classList.add('hidden');
    }
  }

  function renderTripTagChips(containerId, inputId, clearBtnId) {
    const container = document.getElementById(containerId);
    const input = document.getElementById(inputId);
    const clearBtn = document.getElementById(clearBtnId);
    if (!container || !input) return;

    const currentVal = input.value.trim();
    if (clearBtn) {
      clearBtn.classList.toggle('hidden', !currentVal);
    }

    const tags = getHistoricalTripTags(true);
    container.innerHTML = tags
      .map((tag) => {
        const active = currentVal === tag ? 'active' : '';
        return `
          <button
            type="button"
            data-pick-trip-tag="${escapeHtml(tag)}"
            class="trip-chip ${active} px-2.5 py-1 rounded-full text-[11px] font-medium shrink-0"
          >
            ✈️ ${escapeHtml(tag)}
          </button>
        `;
      })
      .join('');
  }

  function renderEntryTypeUI() {
    const expBtn = document.getElementById('entry-type-expense');
    const incBtn = document.getElementById('entry-type-income');
    const submitBtn = document.getElementById('entry-submit-btn');
    const tripSection = document.getElementById('entry-trip-section');

    if (state.entryType === 'expense') {
      expBtn.className = 'px-3.5 py-1.5 rounded-lg text-xs font-semibold transition bg-rose-500/20 text-rose-300 border border-rose-500/40';
      incBtn.className = 'px-3.5 py-1.5 rounded-lg text-xs font-semibold transition text-slate-400 border border-transparent';
      submitBtn.textContent = '記一筆支出';
      tripSection.classList.remove('hidden');
    } else {
      expBtn.className = 'px-3.5 py-1.5 rounded-lg text-xs font-semibold transition text-slate-400 border border-transparent';
      incBtn.className = 'px-3.5 py-1.5 rounded-lg text-xs font-semibold transition bg-emerald-500/20 text-emerald-300 border border-emerald-500/40';
      submitBtn.textContent = '記一筆收入';
      tripSection.classList.add('hidden');
    }
    renderEntryCategoryGrid();
    renderEntryPaymentUI();
    renderTripTagChips('entry-trip-chips', 'entry-trip-tag', 'entry-trip-clear');
  }

  function renderRecentTripFilterBar() {
    const bar = document.getElementById('recent-trip-filter-bar');
    const dbTags = getHistoricalTripTags(false);

    // 若目前選取的特定旅遊標籤已不存在，回退至全部
    if (
      state.tripFilter !== 'all' &&
      state.tripFilter !== 'any_trip' &&
      !dbTags.includes(state.tripFilter)
    ) {
      state.tripFilter = 'all';
    }

    const pills = [
      { key: 'all', label: '全部旅程' },
      { key: 'any_trip', label: '✈️ 僅看旅遊' },
      ...dbTags.map((tag) => ({ key: tag, label: `✈️ ${tag}` }))
    ];

    bar.innerHTML = pills
      .map((p) => {
        const isActive = state.tripFilter === p.key;
        const cls =
          p.key === 'all'
            ? `filter-chip ${isActive ? 'active' : ''}`
            : `trip-chip ${isActive ? 'active' : ''}`;
        return `
          <button
            type="button"
            data-trip-filter="${escapeHtml(p.key)}"
            class="${cls} px-3 py-1 rounded-full text-[11px] font-medium shrink-0"
          >
            ${escapeHtml(p.label)}
          </button>
        `;
      })
      .join('');
  }

  function renderRecentTransactions() {
    renderRecentTripFilterBar();

    const listEl = document.getElementById('recent-tx-list');
    const countEl = document.getElementById('recent-tx-count');
    const summaryBar = document.getElementById('recent-trip-summary-bar');
    const summaryLabel = document.getElementById('recent-trip-summary-label');
    const summaryAmt = document.getElementById('recent-trip-summary-amount');

    // 篩選旅遊標籤時使用完整歷史旅遊交易，避免超過近 60 筆而被截斷
    let sourceList = state.recentTransactions;
    if (state.tripFilter === 'any_trip') {
      sourceList = state.tripTransactions;
    } else if (state.tripFilter !== 'all') {
      sourceList = state.tripTransactions.filter((t) => t.trip_tag === state.tripFilter);
    }

    const filtered = sourceList.filter((tx) => {
      if (state.recentFilter === 'credit_card') return tx.payment_method === 'credit_card';
      if (state.recentFilter === 'cash') return tx.payment_method === 'cash' && tx.type === 'expense';
      if (state.recentFilter === 'income') return tx.type === 'income';
      return true;
    });

    countEl.textContent = `${filtered.length} 筆`;

    if (state.tripFilter !== 'all') {
      const tripExpenseTotal = filtered
        .filter((t) => t.type === 'expense')
        .reduce((s, t) => s + t.amount, 0);
      summaryLabel.textContent =
        state.tripFilter === 'any_trip'
          ? `✈️ 全部旅遊消費（${filtered.length} 筆）`
          : `✈️ ${state.tripFilter}（${filtered.length} 筆）`;
      summaryAmt.textContent = formatMoney(tripExpenseTotal);
      summaryBar.classList.remove('hidden');
    } else {
      summaryBar.classList.add('hidden');
    }

    if (filtered.length === 0) {
      listEl.innerHTML = `<div class="py-8 text-center text-xs text-slate-500">目前沒有符合條件的交易紀錄</div>`;
      return;
    }

    listEl.innerHTML = filtered
      .map((tx) => {
        const isIncome = tx.type === 'income';
        const isInvest = tx.type === 'invest_transfer';
        const amountClass = isIncome
          ? 'text-emerald-400'
          : isInvest
          ? 'text-sky-400'
          : 'text-slate-100';
        const amountStr = isIncome
          ? `+${formatMoney(tx.amount)}`
          : `-${formatMoney(tx.amount)}`;
        const pmBadge =
          tx.payment_method === 'credit_card'
            ? `<span class="text-[10px] px-1.5 py-0.5 rounded-md bg-sky-500/15 text-sky-300 border border-sky-500/25">💳 刷卡${tx.billing_month ? ` ${escapeHtml(tx.billing_month)}` : ''}</span>`
            : `<span class="text-[10px] px-1.5 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/25">💵 現金</span>`;
        const tripBadge = tx.trip_tag
          ? `<span class="trip-badge text-[10px] px-2 py-0.5 rounded-full font-semibold">✈️ ${escapeHtml(tx.trip_tag)}</span>`
          : '';
        const catColor = getCategoryColor(tx.category);
        const recMark =
          tx.payment_method === 'credit_card' && tx.is_reconciled
            ? `<span class="text-[10px] text-emerald-400" title="已核對">✓</span>`
            : '';
        const title = tx.item || tx.category;
        const subNote = tx.note && tx.note !== title ? ` · ${tx.note}` : '';

        return `
          <button
            type="button"
            data-edit-tx-id="${escapeHtml(tx.id)}"
            class="w-full text-left sub-tile p-3 flex items-center justify-between gap-3 hover:border-slate-600/80 active:scale-[0.99] transition"
          >
            <div class="min-w-0 flex-1 space-y-1">
              <div class="flex items-center gap-2 min-w-0">
                <span class="w-2 h-2 rounded-full shrink-0" style="background:${catColor}"></span>
                <span class="text-sm font-semibold text-white truncate">${escapeHtml(title)}</span>
                ${recMark}
              </div>
              <div class="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                <span class="tabular-nums">${escapeHtml(tx.tx_date)}</span>
                <span class="px-1.5 py-0.5 rounded-md bg-slate-800 text-slate-300 text-[10px]">${escapeHtml(tx.category)}</span>
                ${pmBadge}
                ${tripBadge}
                ${subNote ? `<span class="truncate max-w-[140px] text-slate-500">${escapeHtml(subNote)}</span>` : ''}
              </div>
            </div>
            <div class="text-right shrink-0">
              <div class="text-sm font-bold tabular-nums ${amountClass}">${amountStr}</div>
              <div class="text-[10px] text-slate-500 mt-0.5">點擊編輯</div>
            </div>
          </button>
        `;
      })
      .join('');
  }

  // =========================================================================
  // 渲染：分頁三（信用卡差異對帳器）
  // =========================================================================
  function renderReconcile() {
    const bm = state.reconcileMonth;
    const stmt = state.reconcileStatement;
    const closingDay = stmt?.closing_day || CFG.CREDIT_CARD_CLOSING_DAY;
    const dueDay = stmt?.due_day || CFG.CREDIT_CARD_DUE_DAY;
    const info = getBillingCycleInfo(bm, closingDay, dueDay);

    document.getElementById('rec-billing-month-label').textContent = bm;
    document.getElementById('rec-cycle-range').textContent = info.rangeFull;
    document.getElementById('rec-due-date').textContent = info.dueFull;

    // 計算系統加總本期刷卡總額（支出為正，刷卡退費/折抵 income 為負）
    const txs = state.reconcileTransactions;
    const systemTotal = txs.reduce((sum, tx) => {
      return sum + (tx.type === 'income' ? -tx.amount : tx.amount);
    }, 0);
    const reconciledCount = txs.filter((t) => t.is_reconciled).length;

    document.getElementById('rec-system-total').textContent = formatMoney(systemTotal);
    document.getElementById('rec-checked-progress').textContent = `${reconciledCount} / ${txs.length} 筆`;

    const billInput = document.getElementById('rec-actual-bill');
    const hasActual = stmt && stmt.actual_bill_amount !== null && stmt.actual_bill_amount !== undefined;
    const actualBill = hasActual ? Math.round(Number(stmt.actual_bill_amount)) : null;
    if (document.activeElement !== billInput) {
      billInput.value = actualBill !== null ? String(actualBill) : '';
    }

    const settledSwitch = document.getElementById('rec-settled-switch');
    settledSwitch.setAttribute('aria-checked', stmt?.is_settled ? 'true' : 'false');

    // 差額區
    const diffCard = document.getElementById('rec-diff-card');
    const diffAmtEl = document.getElementById('rec-diff-amount');
    const diffHintEl = document.getElementById('rec-diff-hint');
    const adjustBtn = document.getElementById('rec-adjust-btn');

    if (actualBill === null) {
      diffCard.className = 'rounded-2xl p-3.5 bg-slate-900/80 border border-slate-700/70 space-y-2.5';
      diffAmtEl.className = 'text-base font-bold tabular-nums text-slate-400';
      diffAmtEl.textContent = '尚未輸入帳單';
      diffHintEl.textContent = '請輸入銀行電子帳單實收總額並點「儲存帳單」，系統將自動比對差額。';
      adjustBtn.classList.add('hidden');
    } else {
      const diff = actualBill - systemTotal;
      if (diff === 0) {
        diffCard.className = 'rounded-2xl p-3.5 bg-emerald-500/10 border border-emerald-500/35 space-y-2';
        diffAmtEl.className = 'text-lg font-extrabold tabular-nums text-emerald-300';
        diffAmtEl.textContent = '$0 ✅ 完全吻合';
        diffHintEl.textContent = '銀行電子帳單與系統刷卡紀錄分毫不差！';
        adjustBtn.classList.add('hidden');
      } else if (diff > 0) {
        diffCard.className = 'rounded-2xl p-3.5 bg-amber-500/10 border border-amber-500/40 space-y-3';
        diffAmtEl.className = 'text-lg font-extrabold tabular-nums text-amber-300';
        diffAmtEl.textContent = formatMoney(diff, true);
        diffHintEl.textContent = `銀行實收比系統多 ${formatMoney(diff)}（可能有漏記消費或海外手續費）。可核對下方明細或直接補登差額。`;
        adjustBtn.textContent = `一鍵補登差額調整（支出 +${formatMoney(diff)} 使帳面歸零）`;
        adjustBtn.classList.remove('hidden');
      } else {
        const absDiff = Math.abs(diff);
        diffCard.className = 'rounded-2xl p-3.5 bg-sky-500/10 border border-sky-500/40 space-y-3';
        diffAmtEl.className = 'text-lg font-extrabold tabular-nums text-sky-300';
        diffAmtEl.textContent = formatMoney(diff, true);
        diffHintEl.textContent = `銀行實收比系統少 ${formatMoney(absDiff)}（可能有商店延遲請款尚未入帳，或刷卡金回饋折抵）。可先將未出帳消費「延至下期」，或一鍵寫入折抵調整。`;
        adjustBtn.textContent = `一鍵補登折抵調整（折抵 -${formatMoney(absDiff)} 使帳面歸零）`;
        adjustBtn.classList.remove('hidden');
      }
    }

    // 刷卡明細清單
    const listEl = document.getElementById('rec-tx-list');
    const filtered = txs.filter((tx) => {
      if (state.reconcileFilter === 'unreconciled') return !tx.is_reconciled;
      if (state.reconcileFilter === 'reconciled') return tx.is_reconciled;
      return true;
    });

    if (filtered.length === 0) {
      const msg =
        txs.length === 0
          ? `${bm} 期目前沒有刷卡消費紀錄`
          : state.reconcileFilter === 'unreconciled'
          ? '太棒了！本期刷卡明細已全部核對完畢'
          : '目前沒有已核對項目';
      listEl.innerHTML = `<div class="py-8 text-center text-xs text-slate-500">${escapeHtml(msg)}</div>`;
      return;
    }

    const nextBm = shiftMonth(bm, 1);
    listEl.innerHTML = filtered
      .map((tx) => {
        const rowStateClass = tx.is_reconciled ? 'reconciled' : 'unreconciled';
        const isCredit = tx.type === 'income';
        const amtText = isCredit ? `-${formatMoney(tx.amount)}` : formatMoney(tx.amount);
        const amtColor = isCredit ? 'text-emerald-400' : 'text-white';
        const title = tx.item || tx.category;

        return `
          <div class="reconcile-row ${rowStateClass} rounded-2xl border p-3 flex items-center justify-between gap-2.5">
            <!-- 左側核對打勾點擊區 -->
            <button
              type="button"
              data-toggle-reconcile="${escapeHtml(tx.id)}"
              class="flex items-center gap-3 min-w-0 flex-1 text-left"
            >
              <span class="w-6 h-6 rounded-full border-2 flex items-center justify-center shrink-0 transition ${
                tx.is_reconciled
                  ? 'bg-emerald-500 border-emerald-400 text-slate-950'
                  : 'border-amber-400/80 bg-slate-900/70 text-transparent'
              }">
                <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="3" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7" />
                </svg>
              </span>
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-1.5">
                  <span class="text-sm font-semibold text-white truncate">${escapeHtml(title)}</span>
                  ${
                    tx.is_reconciled
                      ? '<span class="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 shrink-0">已核對</span>'
                      : '<span class="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 shrink-0">未核對</span>'
                  }
                </div>
                <div class="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400 mt-0.5">
                  <span class="tabular-nums">${escapeHtml(tx.tx_date)}</span>
                  <span>${escapeHtml(tx.category)}</span>
                  ${tx.trip_tag ? `<span class="trip-badge text-[10px] px-1.5 py-0.2 rounded-full">✈️ ${escapeHtml(tx.trip_tag)}</span>` : ''}
                  ${isCredit ? '<span class="text-emerald-400">折抵／退款</span>' : ''}
                </div>
              </div>
            </button>

            <!-- 右側金額與延至下期 -->
            <div class="flex flex-col items-end gap-1.5 shrink-0">
              <span class="text-sm font-bold tabular-nums ${amtColor}">${amtText}</span>
              <div class="flex items-center gap-1">
                <button
                  type="button"
                  data-edit-tx-id="${escapeHtml(tx.id)}"
                  class="px-2 py-1 rounded-lg bg-slate-800/90 border border-slate-700 text-[10px] font-medium text-slate-300 active:scale-95"
                >
                  編輯
                </button>
                <button
                  type="button"
                  data-defer-tx-id="${escapeHtml(tx.id)}"
                  title="將此筆歸屬帳期順延至 ${escapeHtml(nextBm)}"
                  class="px-2 py-1 rounded-lg bg-sky-500/15 border border-sky-500/35 text-[10px] font-semibold text-sky-300 hover:bg-sky-500/25 active:scale-95"
                >
                  延至下期 →
                </button>
              </div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  // =========================================================================
  // 渲染：分頁四（固定支出管理）
  // =========================================================================
  function renderRecurring() {
    const items = state.recurringExpenses;
    const activeItems = items.filter((r) => r.is_active);
    const activeTotal = activeItems.reduce((s, r) => s + r.amount, 0);
    const cardTotal = activeItems
      .filter((r) => r.payment_method === 'credit_card')
      .reduce((s, r) => s + r.amount, 0);
    const cashTotal = activeItems
      .filter((r) => r.payment_method === 'cash')
      .reduce((s, r) => s + r.amount, 0);

    document.getElementById('recurring-active-total').textContent = formatMoney(activeTotal);
    document.getElementById('recurring-summary-sub').textContent =
      `刷卡 ${formatMoney(cardTotal)}・現金 ${formatMoney(cashTotal)}・啟用 ${activeItems.length} / ${items.length} 項`;

    const listEl = document.getElementById('recurring-list');
    if (items.length === 0) {
      listEl.innerHTML = `<div class="glass-card py-10 text-center text-xs text-slate-500">尚未設定任何固定支出，點右上角「+ 新增項目」開始建立</div>`;
      return;
    }

    listEl.innerHTML = items
      .map((item) => {
        const pmBadge =
          item.payment_method === 'credit_card'
            ? '<span class="text-[10px] px-1.5 py-0.5 rounded-md bg-sky-500/15 text-sky-300 border border-sky-500/25">💳 刷卡</span>'
            : '<span class="text-[10px] px-1.5 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/25">💵 現金</span>';
        const dimClass = item.is_active ? '' : 'opacity-55';
        const catColor = getCategoryColor(item.category);

        return `
          <div class="glass-card p-4 flex items-center justify-between gap-3 ${dimClass}">
            <div class="min-w-0 flex-1 space-y-1">
              <div class="flex items-center gap-2">
                <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${catColor}"></span>
                <span class="text-sm font-bold text-white truncate">${escapeHtml(item.name)}</span>
              </div>
              <div class="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                <span class="px-1.5 py-0.5 rounded-md bg-slate-800 text-slate-300 text-[10px]">${escapeHtml(item.category)}</span>
                ${pmBadge}
                <span class="tabular-nums">每月 ${item.day_of_month} 號</span>
              </div>
            </div>

            <div class="flex items-center gap-3 shrink-0">
              <div class="text-right">
                <div class="text-base font-extrabold tabular-nums text-white">${formatMoney(item.amount)}</div>
                <button
                  type="button"
                  data-edit-recurring-id="${escapeHtml(item.id)}"
                  class="text-[11px] text-sky-400 hover:underline mt-0.5"
                >
                  修改金額
                </button>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked="${item.is_active ? 'true' : 'false'}"
                data-toggle-recurring-id="${escapeHtml(item.id)}"
                class="ios-switch"
                title="切換啟用／停用"
              >
                <span class="ios-switch-thumb"></span>
              </button>
            </div>
          </div>
        `;
      })
      .join('');
  }

  function renderAll() {
    renderOverview();
    renderEntryTypeUI();
    renderRecentTransactions();
    renderReconcile();
    renderRecurring();
  }

  // =========================================================================
  // 頁籤切換
  // =========================================================================
  function switchTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('hidden', panel.id !== `panel-${tabName}`);
    });
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    const meta = TAB_META[tabName] || TAB_META.overview;
    document.getElementById('header-title').textContent = meta.title;
    document.getElementById('header-subtitle').textContent = meta.subtitle;
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  // =========================================================================
  // 互動事件與 CRUD 動作
  // =========================================================================
  function populateCategorySelect(selectEl, txType, currentValue) {
    let options = [];
    if (txType === 'income') {
      options = [...CFG.INCOME_CATEGORIES];
    } else if (txType === 'invest_transfer') {
      options = ['轉入股市'];
    } else {
      options = state.expenseCategories.map((c) => c.name);
    }
    if (currentValue && !options.includes(currentValue)) {
      options.push(currentValue);
    }
    selectEl.innerHTML = options
      .map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`)
      .join('');
    selectEl.value = currentValue || options[0] || CFG.DEFAULT_FALLBACK_CATEGORY;
  }

  function openEditTxModal(txId) {
    const tx =
      state.recentTransactions.find((t) => t.id === txId) ||
      state.tripTransactions.find((t) => t.id === txId) ||
      state.reconcileTransactions.find((t) => t.id === txId) ||
      state.overviewTransactions.find((t) => t.id === txId) ||
      state.sixMonthTransactions.find((t) => t.id === txId);
    if (!tx) return;

    document.getElementById('edit-tx-id').value = tx.id;
    document.getElementById('edit-tx-type').value = tx.type;
    populateCategorySelect(document.getElementById('edit-tx-category'), tx.type, tx.category);
    document.getElementById('edit-tx-item').value = tx.item || '';
    document.getElementById('edit-tx-amount').value = tx.amount;
    document.getElementById('edit-tx-date').value = tx.tx_date;
    document.getElementById('edit-tx-pm').value = tx.payment_method || 'credit_card';
    document.getElementById('edit-tx-billing').value = tx.billing_month || '';
    document.getElementById('edit-tx-trip-tag').value = tx.trip_tag || '';
    document.getElementById('edit-tx-note').value = tx.note || '';
    renderTripTagChips('edit-trip-chips', 'edit-tx-trip-tag', 'edit-trip-clear');

    openModal('modal-edit-tx');
  }

  function openRecurringModal(recId = null) {
    const catSelect = document.getElementById('rec-edit-category');
    const rec = recId ? state.recurringExpenses.find((r) => r.id === recId) : null;

    document.getElementById('modal-recurring-title').textContent = rec ? '編輯固定支出' : '新增固定支出';
    document.getElementById('rec-edit-id').value = rec ? rec.id : '';
    document.getElementById('rec-edit-name').value = rec ? rec.name : '';
    populateCategorySelect(catSelect, 'expense', rec ? rec.category : '訂閱');
    document.getElementById('rec-edit-amount').value = rec ? rec.amount : '';
    document.getElementById('rec-edit-day').value = rec ? rec.day_of_month : 1;
    document.getElementById('rec-edit-pm').value = rec ? rec.payment_method : 'credit_card';
    document.getElementById('rec-edit-active').checked = rec ? rec.is_active : true;
    document.getElementById('btn-delete-recurring').classList.toggle('hidden', !rec);

    openModal('modal-recurring');
  }

  function bindEvents() {
    // 登入表單
    document.getElementById('login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = document.getElementById('login-email').value.trim();
      const password = document.getElementById('login-password').value;
      const errEl = document.getElementById('login-error');
      const btn = document.getElementById('login-submit');

      errEl.classList.add('hidden');
      btn.disabled = true;
      btn.textContent = '登入中…';

      try {
        const { error } = await sb.auth.signInWithPassword({ email, password });
        if (error) {
          errEl.textContent = error.message === 'Invalid login credentials'
            ? 'Email 或密碼錯誤，請再試一次。'
            : `登入失敗：${error.message}`;
          errEl.classList.remove('hidden');
        }
      } catch (err) {
        errEl.textContent = `連線發生錯誤：${err.message || err}`;
        errEl.classList.remove('hidden');
      } finally {
        btn.disabled = false;
        btn.textContent = '登入雲端帳本';
      }
    });

    // 重新整理與登出
    document.getElementById('btn-refresh').addEventListener('click', () => {
      refreshAllData(true).then(() => showToast('已與雲端帳本完成同步', 'success'));
    });

    document.getElementById('btn-logout').addEventListener('click', async () => {
      if (!confirm('確定要登出目前帳號嗎？')) return;
      await sb.auth.signOut();
      showToast('已登出帳號', 'info');
    });

    // 底部 4 格導覽
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // 關閉所有 Modal
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });
    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) backdrop.classList.add('hidden');
      });
    });

    // ---- 分頁一：總覽月份切換 & 目標編輯 ----
    document.getElementById('overview-prev-month').addEventListener('click', async () => {
      state.overviewMonth = shiftMonth(state.overviewMonth, -1);
      await loadOverviewData();
      renderOverview();
    });
    document.getElementById('overview-next-month').addEventListener('click', async () => {
      state.overviewMonth = shiftMonth(state.overviewMonth, 1);
      await loadOverviewData();
      renderOverview();
    });
    document.getElementById('overview-today-month').addEventListener('click', async () => {
      state.overviewMonth = getTaiwanToday().ym;
      await loadOverviewData();
      renderOverview();
    });

    function syncGoalModalUI() {
      const sw = document.getElementById('goal-auto-sync-switch');
      const budgetInput = document.getElementById('goal-budget');
      const hintEl = document.getElementById('goal-auto-sync-hint');
      const actualIncome = getOverviewMonthIncome();

      sw.setAttribute('aria-checked', state.goalModalAutoSync ? 'true' : 'false');

      if (state.goalModalAutoSync) {
        budgetInput.disabled = true;
        if (actualIncome > 0) {
          budgetInput.value = actualIncome;
          hintEl.textContent = `⚡ 已偵測到 ${state.overviewMonth} 實際入帳收入 ${formatMoney(actualIncome)}，將自動作為本月預算基準。`;
          hintEl.className = 'text-[11px] px-2.5 py-1.5 rounded-xl bg-sky-500/12 border border-sky-500/25 text-sky-300 leading-relaxed';
        } else {
          budgetInput.value = state.goalModalSavedBudget;
          hintEl.textContent = `尚無入帳收入，將暫用預設預算 ${formatMoney(state.goalModalSavedBudget)}；待當月有收入入帳即自動切換。`;
          hintEl.className = 'text-[11px] px-2.5 py-1.5 rounded-xl bg-amber-500/12 border border-amber-500/30 text-amber-300 leading-relaxed';
        }
        hintEl.classList.remove('hidden');
      } else {
        budgetInput.disabled = false;
        budgetInput.value = state.goalModalSavedBudget;
        hintEl.classList.add('hidden');
      }
    }

    document.getElementById('overview-exclude-trip-switch').addEventListener('click', () => {
      state.excludeTripFromBudget = !state.excludeTripFromBudget;
      saveExcludeTripPref(state.excludeTripFromBudget);
      renderOverview();
      showToast(
        state.excludeTripFromBudget
          ? '日常預算已排除旅遊標籤花費'
          : '日常預算已改為計入旅遊花費',
        'info'
      );
    });

    document.getElementById('trip-stats-list').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-jump-trip-tag]');
      if (!btn) return;
      const tag = btn.dataset.jumpTripTag;
      state.recentFilter = 'all';
      state.tripFilter = tag;
      document.querySelectorAll('.tx-filter-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.txFilter === 'all');
      });
      switchTab('entry');
      renderRecentTransactions();
      const targetSec = document.getElementById('recent-tx-section');
      if (targetSec) {
        setTimeout(() => targetSec.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
      }
    });

    document.getElementById('btn-edit-goal').addEventListener('click', () => {
      const g = state.savingsGoal || {
        monthly_budget: 0,
        target_saving: 0,
        monthly_income: 0,
        auto_sync_income: false
      };
      state.goalModalAutoSync = Boolean(g.auto_sync_income);
      state.goalModalSavedBudget = Math.round(Number(g.monthly_budget) || 0);
      document.getElementById('modal-goal-title').textContent = `編輯 ${state.overviewMonth} 預算與存款目標`;
      document.getElementById('goal-target-saving').value = Math.round(Number(g.target_saving) || 0);
      document.getElementById('goal-income').value = Math.round(Number(g.monthly_income) || 0);
      syncGoalModalUI();
      openModal('modal-goal');
    });

    document.getElementById('goal-auto-sync-switch').addEventListener('click', () => {
      if (!state.goalModalAutoSync) {
        state.goalModalSavedBudget = Math.max(
          0,
          Math.round(Number(document.getElementById('goal-budget').value) || 0)
        );
      }
      state.goalModalAutoSync = !state.goalModalAutoSync;
      syncGoalModalUI();
    });

    document.getElementById('goal-budget').addEventListener('input', (e) => {
      if (!state.goalModalAutoSync) {
        state.goalModalSavedBudget = Math.max(0, Math.round(Number(e.target.value) || 0));
      }
    });

    document.getElementById('goal-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const monthly_budget = state.goalModalAutoSync
        ? state.goalModalSavedBudget
        : Math.max(0, Math.round(Number(document.getElementById('goal-budget').value) || 0));
      const target_saving = Math.max(0, Math.round(Number(document.getElementById('goal-target-saving').value) || 0));
      const monthly_income = Math.max(0, Math.round(Number(document.getElementById('goal-income').value) || 0));
      const auto_sync_income = Boolean(state.goalModalAutoSync);

      try {
        const { data, error } = await sb
          .from('savings_goals')
          .upsert(
            {
              month: state.overviewMonth,
              monthly_budget,
              target_saving,
              monthly_income,
              auto_sync_income
            },
            { onConflict: 'month' }
          )
          .select()
          .single();

        if (error) throw error;
        state.savingsGoal = {
          ...data,
          auto_sync_income: Boolean(data.auto_sync_income)
        };
        closeModal('modal-goal');
        renderOverview();
        showToast(
          `已更新 ${state.overviewMonth} 目標${auto_sync_income ? '（已開啟收入自動連動）' : ''}`,
          'success'
        );
      } catch (err) {
        showToast(`儲存失敗：${err.message || err}`, 'error');
      }
    });

    // ---- 分頁二：快速補記 ----
    document.getElementById('entry-type-expense').addEventListener('click', () => {
      state.entryType = 'expense';
      state.entryCategoryManual = false;
      state.entryCategory = '食物';
      state.entryPaymentMethod = 'credit_card';
      renderEntryTypeUI();
      triggerItemCategoryRecommend();
    });

    document.getElementById('entry-type-income').addEventListener('click', () => {
      state.entryType = 'income';
      state.entryCategoryManual = false;
      state.entryCategory = '薪資';
      state.entryPaymentMethod = 'cash';
      renderEntryTypeUI();
      triggerItemCategoryRecommend();
    });

    function triggerItemCategoryRecommend() {
      const itemText = document.getElementById('entry-item').value.trim();
      const badge = document.getElementById('entry-auto-cat-badge');
      if (!itemText) {
        badge.classList.add('hidden');
        return;
      }
      const matched =
        state.entryType === 'income'
          ? inferIncomeCategory(itemText)
          : inferExpenseCategory(itemText);

      if (matched) {
        badge.textContent = `✨ 關鍵字推薦：${matched}`;
        badge.classList.remove('hidden');
        if (!state.entryCategoryManual) {
          state.entryCategory = matched;
          renderEntryCategoryGrid();
        }
      } else {
        badge.classList.add('hidden');
      }
    }

    document.getElementById('entry-item').addEventListener('input', triggerItemCategoryRecommend);

    document.getElementById('entry-category-grid').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-entry-cat]');
      if (!btn) return;
      state.entryCategory = btn.dataset.entryCat;
      state.entryCategoryManual = true;
      renderEntryCategoryGrid();
    });

    document.getElementById('entry-pm-card').addEventListener('click', () => {
      state.entryPaymentMethod = 'credit_card';
      renderEntryPaymentUI();
    });

    document.getElementById('entry-pm-cash').addEventListener('click', () => {
      state.entryPaymentMethod = 'cash';
      renderEntryPaymentUI();
    });

    document.getElementById('entry-date').addEventListener('change', renderEntryPaymentUI);

    // 旅遊標籤晶片互動（快速補記表單）
    document.getElementById('entry-trip-chips').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pick-trip-tag]');
      if (!btn) return;
      const input = document.getElementById('entry-trip-tag');
      const picked = btn.dataset.pickTripTag;
      input.value = input.value.trim() === picked ? '' : picked;
      renderTripTagChips('entry-trip-chips', 'entry-trip-tag', 'entry-trip-clear');
    });
    document.getElementById('entry-trip-tag').addEventListener('input', () => {
      renderTripTagChips('entry-trip-chips', 'entry-trip-tag', 'entry-trip-clear');
    });
    document.getElementById('entry-trip-clear').addEventListener('click', () => {
      document.getElementById('entry-trip-tag').value = '';
      renderTripTagChips('entry-trip-chips', 'entry-trip-tag', 'entry-trip-clear');
    });

    // 旅遊標籤晶片互動（編輯明細 Modal）
    document.getElementById('edit-trip-chips').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pick-trip-tag]');
      if (!btn) return;
      const input = document.getElementById('edit-tx-trip-tag');
      const picked = btn.dataset.pickTripTag;
      input.value = input.value.trim() === picked ? '' : picked;
      renderTripTagChips('edit-trip-chips', 'edit-tx-trip-tag', 'edit-trip-clear');
    });
    document.getElementById('edit-tx-trip-tag').addEventListener('input', () => {
      renderTripTagChips('edit-trip-chips', 'edit-tx-trip-tag', 'edit-trip-clear');
    });
    document.getElementById('edit-trip-clear').addEventListener('click', () => {
      document.getElementById('edit-tx-trip-tag').value = '';
      renderTripTagChips('edit-trip-chips', 'edit-tx-trip-tag', 'edit-trip-clear');
    });

    document.getElementById('quick-entry-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const item = document.getElementById('entry-item').value.trim();
      const amount = Math.round(Number(document.getElementById('entry-amount').value) || 0);
      const tx_date = document.getElementById('entry-date').value;
      const note = document.getElementById('entry-note').value.trim();
      const rawTripTag =
        state.entryType === 'expense'
          ? document.getElementById('entry-trip-tag').value.trim()
          : '';
      const trip_tag = rawTripTag || null;

      if (!item) return showToast('請輸入品項名稱', 'warning');
      if (amount <= 0) return showToast('金額必須大於 0', 'warning');
      if (!tx_date) return showToast('請選擇日期', 'warning');

      const payment_method = state.entryType === 'expense' ? state.entryPaymentMethod : 'cash';
      const billing_month = calculateBillingMonth(tx_date, payment_method, state.entryType);

      const submitBtn = document.getElementById('entry-submit-btn');
      submitBtn.disabled = true;

      try {
        const { error } = await sb.from('transactions').insert({
          type: state.entryType,
          category: state.entryCategory,
          item,
          amount,
          payment_method,
          tx_date,
          billing_month,
          trip_tag,
          is_reconciled: false,
          note
        });
        if (error) throw error;

        // 重設表單並維持今天日期與預設刷卡
        document.getElementById('entry-item').value = '';
        document.getElementById('entry-amount').value = '';
        document.getElementById('entry-note').value = '';
        document.getElementById('entry-trip-tag').value = '';
        document.getElementById('entry-auto-cat-badge').classList.add('hidden');
        state.entryCategoryManual = false;

        await Promise.all([
          loadOverviewData(),
          loadRecentTransactions(),
          loadTripTransactions(),
          loadReconcileData()
        ]);
        renderAll();
        showToast(
          `已記錄 ${item} ${formatMoney(amount)}${trip_tag ? ` [✈️ ${trip_tag}]` : ''}${billing_month ? `（歸屬 ${billing_month} 期）` : ''}`,
          'success'
        );
      } catch (err) {
        showToast(`新增失敗：${err.message || err}`, 'error');
      } finally {
        submitBtn.disabled = false;
      }
    });

    // 近期明細篩選（支付／類型 + 旅遊標籤）與點擊編輯
    document.querySelectorAll('.tx-filter-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.recentFilter = btn.dataset.txFilter;
        document.querySelectorAll('.tx-filter-btn').forEach((b) => {
          b.classList.toggle('active', b === btn);
        });
        renderRecentTransactions();
      });
    });

    document.getElementById('recent-trip-filter-bar').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-trip-filter]');
      if (!btn) return;
      state.tripFilter = btn.dataset.tripFilter;
      renderRecentTransactions();
    });

    document.getElementById('recent-tx-list').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-edit-tx-id]');
      if (!btn) return;
      openEditTxModal(btn.dataset.editTxId);
    });

    // 編輯交易 Modal 連動
    function syncEditModalBilling() {
      const txType = document.getElementById('edit-tx-type').value;
      const pm = document.getElementById('edit-tx-pm').value;
      const dt = document.getElementById('edit-tx-date').value;
      const bmInput = document.getElementById('edit-tx-billing');
      if (txType === 'expense' && pm === 'credit_card') {
        bmInput.value = calculateBillingMonth(dt, pm, txType) || '';
      } else {
        bmInput.value = '';
      }
    }

    document.getElementById('edit-tx-type').addEventListener('change', (e) => {
      const t = e.target.value;
      populateCategorySelect(document.getElementById('edit-tx-category'), t, null);
      if (t !== 'expense') {
        document.getElementById('edit-tx-pm').value = 'cash';
      }
      syncEditModalBilling();
    });
    document.getElementById('edit-tx-pm').addEventListener('change', syncEditModalBilling);
    document.getElementById('edit-tx-date').addEventListener('change', syncEditModalBilling);

    document.getElementById('edit-tx-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = document.getElementById('edit-tx-id').value;
      const type = document.getElementById('edit-tx-type').value;
      const category = document.getElementById('edit-tx-category').value;
      const item = document.getElementById('edit-tx-item').value.trim();
      const amount = Math.round(Number(document.getElementById('edit-tx-amount').value) || 0);
      const tx_date = document.getElementById('edit-tx-date').value;
      const payment_method = document.getElementById('edit-tx-pm').value;
      const rawBilling = document.getElementById('edit-tx-billing').value.trim();
      const billing_month =
        payment_method === 'credit_card'
          ? rawBilling || calculateBillingMonth(tx_date, payment_method, type)
          : null;
      const rawTripTag = document.getElementById('edit-tx-trip-tag').value.trim();
      const trip_tag = rawTripTag || null;
      const note = document.getElementById('edit-tx-note').value.trim();

      if (amount <= 0) return showToast('金額必須大於 0', 'warning');

      try {
        const { error } = await sb
          .from('transactions')
          .update({
            type,
            category,
            item,
            amount,
            tx_date,
            payment_method,
            billing_month,
            trip_tag,
            note
          })
          .eq('id', id);
        if (error) throw error;

        closeModal('modal-edit-tx');
        await Promise.all([
          loadOverviewData(),
          loadRecentTransactions(),
          loadTripTransactions(),
          loadReconcileData()
        ]);
        renderAll();
        showToast('交易紀錄已更新', 'success');
      } catch (err) {
        showToast(`更新失敗：${err.message || err}`, 'error');
      }
    });

    document.getElementById('btn-delete-tx').addEventListener('click', async () => {
      const id = document.getElementById('edit-tx-id').value;
      if (!id || !confirm('確定要永久刪除這筆交易紀錄嗎？')) return;

      try {
        const { error } = await sb.from('transactions').delete().eq('id', id);
        if (error) throw error;
        closeModal('modal-edit-tx');
        await Promise.all([
          loadOverviewData(),
          loadRecentTransactions(),
          loadTripTransactions(),
          loadReconcileData()
        ]);
        renderAll();
        showToast('已刪除該筆交易', 'info');
      } catch (err) {
        showToast(`刪除失敗：${err.message || err}`, 'error');
      }
    });

    // ---- 分頁三：信用卡差異對帳器 ----
    document.getElementById('rec-prev-cycle').addEventListener('click', async () => {
      state.reconcileMonth = shiftMonth(state.reconcileMonth, -1);
      await loadReconcileData();
      renderReconcile();
    });
    document.getElementById('rec-next-cycle').addEventListener('click', async () => {
      state.reconcileMonth = shiftMonth(state.reconcileMonth, 1);
      await loadReconcileData();
      renderReconcile();
    });
    document.getElementById('rec-current-cycle').addEventListener('click', async () => {
      const now = getTaiwanToday();
      state.reconcileMonth = calculateBillingMonth(now.iso, 'credit_card', 'expense') || now.ym;
      await loadReconcileData();
      renderReconcile();
    });

    document.getElementById('rec-save-bill-btn').addEventListener('click', async () => {
      const raw = document.getElementById('rec-actual-bill').value.trim();
      const actual_bill_amount = raw === '' ? null : Math.max(0, Math.round(Number(raw)));
      if (raw !== '' && Number.isNaN(actual_bill_amount)) {
        return showToast('請輸入有效的帳單金額', 'warning');
      }

      try {
        const payload = {
          billing_month: state.reconcileMonth,
          closing_day: state.reconcileStatement?.closing_day || CFG.CREDIT_CARD_CLOSING_DAY,
          due_day: state.reconcileStatement?.due_day || CFG.CREDIT_CARD_DUE_DAY,
          actual_bill_amount,
          is_settled: Boolean(state.reconcileStatement?.is_settled)
        };
        const { data, error } = await sb
          .from('credit_card_statements')
          .upsert(payload, { onConflict: 'billing_month' })
          .select()
          .single();
        if (error) throw error;

        state.reconcileStatement = data;
        renderReconcile();
        showToast(`已儲存 ${state.reconcileMonth} 期銀行實收帳單`, 'success');
      } catch (err) {
        showToast(`儲存失敗：${err.message || err}`, 'error');
      }
    });

    document.getElementById('rec-settled-switch').addEventListener('click', async () => {
      const nextVal = !Boolean(state.reconcileStatement?.is_settled);
      const raw = document.getElementById('rec-actual-bill').value.trim();
      const actualVal =
        raw !== ''
          ? Math.max(0, Math.round(Number(raw)))
          : state.reconcileStatement?.actual_bill_amount ?? null;

      try {
        const { data, error } = await sb
          .from('credit_card_statements')
          .upsert(
            {
              billing_month: state.reconcileMonth,
              closing_day: state.reconcileStatement?.closing_day || CFG.CREDIT_CARD_CLOSING_DAY,
              due_day: state.reconcileStatement?.due_day || CFG.CREDIT_CARD_DUE_DAY,
              actual_bill_amount: actualVal,
              is_settled: nextVal
            },
            { onConflict: 'billing_month' }
          )
          .select()
          .single();
        if (error) throw error;

        state.reconcileStatement = data;
        renderReconcile();
        showToast(nextVal ? '已標記本期帳單為已繳款結案' : '已取消結案標記', 'info');
      } catch (err) {
        showToast(`更新狀態失敗：${err.message || err}`, 'error');
      }
    });

    // 一鍵補登差額調整
    document.getElementById('rec-adjust-btn').addEventListener('click', async () => {
      const stmt = state.reconcileStatement;
      if (!stmt || stmt.actual_bill_amount === null || stmt.actual_bill_amount === undefined) {
        return showToast('請先儲存銀行電子帳單實收總額', 'warning');
      }
      const actualBill = Math.round(Number(stmt.actual_bill_amount));
      const systemTotal = state.reconcileTransactions.reduce(
        (sum, tx) => sum + (tx.type === 'income' ? -tx.amount : tx.amount),
        0
      );
      const diff = actualBill - systemTotal;
      if (diff === 0) return showToast('目前差額已為 $0', 'info');

      const cycle = getBillingCycleInfo(
        state.reconcileMonth,
        stmt.closing_day || CFG.CREDIT_CARD_CLOSING_DAY,
        stmt.due_day || CFG.CREDIT_CARD_DUE_DAY
      );
      const nowIso = getTaiwanToday().iso;
      const txDate =
        nowIso >= cycle.startIso && nowIso <= cycle.endIso ? nowIso : cycle.endIso;

      const isExtraExpense = diff > 0;
      const absDiff = Math.abs(diff);
      const confirmMsg = isExtraExpense
        ? `確定要補登一筆 ${formatMoney(absDiff)} 的「信用卡帳單差額調整」（雜費・刷卡・${state.reconcileMonth} 期），使差額歸零嗎？`
        : `確定要補登一筆 ${formatMoney(absDiff)} 的「信用卡帳單折抵調整」（折抵・刷卡・${state.reconcileMonth} 期），使差額歸零嗎？`;
      if (!confirm(confirmMsg)) return;

      try {
        const payload = isExtraExpense
          ? {
              type: 'expense',
              category: CFG.DEFAULT_FALLBACK_CATEGORY,
              item: '信用卡帳單差額調整',
              amount: absDiff,
              payment_method: 'credit_card',
              tx_date: txDate,
              billing_month: state.reconcileMonth,
              is_reconciled: true,
              note: `對帳補登（帳單 ${actualBill} - 系統 ${systemTotal}）`
            }
          : {
              type: 'income',
              category: '其他收入',
              item: '信用卡帳單折抵調整',
              amount: absDiff,
              payment_method: 'credit_card',
              tx_date: txDate,
              billing_month: state.reconcileMonth,
              is_reconciled: true,
              note: `帳單折抵調整（系統 ${systemTotal} - 帳單 ${actualBill}）`
            };

        const { error } = await sb.from('transactions').insert(payload);
        if (error) throw error;

        await Promise.all([loadOverviewData(), loadRecentTransactions(), loadReconcileData()]);
        renderAll();
        showToast('已完成差額調整，本期帳目已歸零對齊！', 'success');
      } catch (err) {
        showToast(`補登差額失敗：${err.message || err}`, 'error');
      }
    });

    // 對帳明細篩選
    document.querySelectorAll('.rec-filter-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.reconcileFilter = btn.dataset.recFilter;
        document.querySelectorAll('.rec-filter-btn').forEach((b) => {
          b.classList.toggle('active', b === btn);
        });
        renderReconcile();
      });
    });

    // 對帳明細清單事件委派（打勾核對／延至下期／編輯）
    document.getElementById('rec-tx-list').addEventListener('click', async (e) => {
      const toggleBtn = e.target.closest('[data-toggle-reconcile]');
      if (toggleBtn) {
        const id = toggleBtn.dataset.toggleReconcile;
        const tx = state.reconcileTransactions.find((t) => t.id === id);
        if (!tx) return;
        const nextVal = !tx.is_reconciled;
        tx.is_reconciled = nextVal;
        renderReconcile();

        const { error } = await sb
          .from('transactions')
          .update({ is_reconciled: nextVal })
          .eq('id', id);
        if (error) {
          tx.is_reconciled = !nextVal;
          renderReconcile();
          showToast(`更新核對狀態失敗：${error.message}`, 'error');
        } else {
          const recentTx = state.recentTransactions.find((t) => t.id === id);
          if (recentTx) recentTx.is_reconciled = nextVal;
          const tripTx = state.tripTransactions.find((t) => t.id === id);
          if (tripTx) tripTx.is_reconciled = nextVal;
          renderRecentTransactions();
        }
        return;
      }

      const deferBtn = e.target.closest('[data-defer-tx-id]');
      if (deferBtn) {
        const id = deferBtn.dataset.deferTxId;
        const tx = state.reconcileTransactions.find((t) => t.id === id);
        if (!tx) return;
        const nextBm = shiftMonth(tx.billing_month || state.reconcileMonth, 1);

        try {
          const { error } = await sb
            .from('transactions')
            .update({ billing_month: nextBm, is_reconciled: false })
            .eq('id', id);
          if (error) throw error;

          await Promise.all([
            loadReconcileData(),
            loadRecentTransactions(),
            loadTripTransactions()
          ]);
          renderReconcile();
          renderRecentTransactions();
          showToast(`「${tx.item || tx.category}」已延至 ${nextBm} 期帳單`, 'success');
        } catch (err) {
          showToast(`順延帳期失敗：${err.message || err}`, 'error');
        }
        return;
      }

      const editBtn = e.target.closest('[data-edit-tx-id]');
      if (editBtn) {
        openEditTxModal(editBtn.dataset.editTxId);
      }
    });

    // ---- 分頁四：固定支出管理 ----
    document.getElementById('btn-add-recurring').addEventListener('click', () => {
      openRecurringModal(null);
    });

    document.getElementById('recurring-list').addEventListener('click', async (e) => {
      const toggleBtn = e.target.closest('[data-toggle-recurring-id]');
      if (toggleBtn) {
        const id = toggleBtn.dataset.toggleRecurringId;
        const item = state.recurringExpenses.find((r) => r.id === id);
        if (!item) return;
        const nextVal = !item.is_active;
        item.is_active = nextVal;
        renderRecurring();
        renderOverview();

        const { error } = await sb
          .from('recurring_expenses')
          .update({ is_active: nextVal })
          .eq('id', id);
        if (error) {
          item.is_active = !nextVal;
          renderRecurring();
          renderOverview();
          showToast(`切換狀態失敗：${error.message}`, 'error');
        } else {
          showToast(`「${item.name}」已${nextVal ? '啟用' : '停用'}`, 'info');
        }
        return;
      }

      const editBtn = e.target.closest('[data-edit-recurring-id]');
      if (editBtn) {
        openRecurringModal(editBtn.dataset.editRecurringId);
      }
    });

    document.getElementById('recurring-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = document.getElementById('rec-edit-id').value;
      const name = document.getElementById('rec-edit-name').value.trim();
      const category = document.getElementById('rec-edit-category').value;
      const amount = Math.round(Number(document.getElementById('rec-edit-amount').value) || 0);
      const day_of_month = Math.max(1, Math.min(28, Math.round(Number(document.getElementById('rec-edit-day').value) || 1)));
      const payment_method = document.getElementById('rec-edit-pm').value;
      const is_active = document.getElementById('rec-edit-active').checked;

      if (!name) return showToast('請輸入固定支出名稱', 'warning');
      if (amount <= 0) return showToast('金額必須大於 0', 'warning');

      try {
        if (id) {
          const { error } = await sb
            .from('recurring_expenses')
            .update({ name, category, amount, day_of_month, payment_method, is_active })
            .eq('id', id);
          if (error) throw error;
          showToast(`已更新固定支出「${name}」`, 'success');
        } else {
          const { error } = await sb
            .from('recurring_expenses')
            .insert({ name, category, amount, day_of_month, payment_method, is_active });
          if (error) throw error;
          showToast(`已新增固定支出「${name}」`, 'success');
        }
        closeModal('modal-recurring');
        await loadRecurringExpenses();
        renderRecurring();
        renderOverview();
      } catch (err) {
        showToast(`儲存失敗：${err.message || err}`, 'error');
      }
    });

    document.getElementById('btn-delete-recurring').addEventListener('click', async () => {
      const id = document.getElementById('rec-edit-id').value;
      if (!id || !confirm('確定要刪除此固定支出項目嗎？')) return;

      try {
        const { error } = await sb.from('recurring_expenses').delete().eq('id', id);
        if (error) throw error;
        closeModal('modal-recurring');
        await loadRecurringExpenses();
        renderRecurring();
        renderOverview();
        showToast('已刪除固定支出項目', 'info');
      } catch (err) {
        showToast(`刪除失敗：${err.message || err}`, 'error');
      }
    });
  }

  // =========================================================================
  // 認證流程與初始化
  // =========================================================================
  let currentUserId = null;

  async function handleSession(session, eventName = '') {
    state.session = session;
    document.getElementById('boot-screen').classList.add('hidden');

    const authView = document.getElementById('auth-view');
    const appShell = document.getElementById('app-shell');

    if (session && session.user) {
      const nextUserId = session.user.id;
      authView.classList.add('hidden');
      appShell.classList.remove('hidden');

      // Token 自動背景更新或相同使用者重複事件時，不中斷使用者目前操作
      if (currentUserId === nextUserId && (eventName === 'TOKEN_REFRESHED' || eventName === 'INITIAL_SESSION' || eventName === 'SIGNED_IN')) {
        return;
      }
      currentUserId = nextUserId;

      const entryDateInput = document.getElementById('entry-date');
      if (!entryDateInput.value) {
        entryDateInput.value = getTaiwanToday().iso;
      }

      switchTab(state.activeTab);
      await refreshAllData(true);
    } else {
      currentUserId = null;
      appShell.classList.add('hidden');
      authView.classList.remove('hidden');
    }
  }

  async function init() {
    bindEvents();

    // 註冊 Service Worker（支援離線殼層與加入主畫面）
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').catch((err) => {
          console.warn('Service Worker 註冊略過：', err.message);
        });
      });
    }

    sb.auth.onAuthStateChange((event, session) => {
      handleSession(session, event);
    });

    try {
      const { data, error } = await sb.auth.getSession();
      if (error) throw error;
      await handleSession(data.session, 'BOOT');
    } catch (err) {
      console.error('檢查登入階段失敗：', err);
      document.getElementById('boot-screen').classList.add('hidden');
      document.getElementById('auth-view').classList.remove('hidden');
    }
  }

  init();
})();
