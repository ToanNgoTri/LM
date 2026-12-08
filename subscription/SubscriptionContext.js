import React, {
  createContext,
  useContext,
  useEffect,
  useState,
  useCallback,
  useRef,
} from 'react';
import { Alert, AppState, Platform } from 'react-native';
import { Dirs, FileSystem } from 'react-native-file-access';
import {
  SUBSCRIPTION_SKUS,
  PLANS,
  planLabelFromId,
} from './products';
import { API_BASE } from '../utils/apiConfig';

// Nạp react-native-iap một cách an toàn: nếu native module chưa được build
// (ví dụ đang chạy bản dev chưa link), require sẽ ném lỗi. Khi đó app vẫn chạy
// bình thường ở chế độ Free thay vì crash.
let RNIap = null;
try {
  RNIap = require('react-native-iap');
} catch (e) {
  console.warn('[Subscription] react-native-iap chưa sẵn sàng:', e?.message);
  RNIap = null;
}
const IAP_AVAILABLE = !!(RNIap && RNIap.useIAP);

// ── File cache: hiển thị nhanh trạng thái đã biết trước khi hỏi lại store ────
// Store (Google/Apple) mới là nguồn xác thực — cache chỉ để hiển thị tức thì.
// Khi cài lại app cache mất: Android tự restore lúc mở app, iOS cần người dùng
// bấm "Khôi phục giao dịch đã mua" trong PaywallModal (Apple bắt xác thực Apple ID).
const CACHE_FILE = Dirs.DocumentDir + '/subscription.json';

async function readCache() {
  try {
    if (await FileSystem.exists(CACHE_FILE)) {
      return JSON.parse(await FileSystem.readFile(CACHE_FILE, 'utf8'));
    }
  } catch (_) {}
  return null;
}

async function writeCache(data) {
  try {
    await FileSystem.writeFile(CACHE_FILE, JSON.stringify(data), 'utf8');
  } catch (_) {}
}

// ── Lượt Premium miễn phí — admin đặt từ server ─────────────────────────────
// Cấu hình: Mongo LawMachine.AppConfig, doc _id = 'aiQuota' (sửa qua lawRNTool ▸
// AppConfig), app đọc qua /appConfig -> aiQuota: { mode, total }:
//   mode 'daily'   : mỗi NGÀY được `total` lượt (giờ máy, sang ngày mới đếm lại)
//   mode 'install' : chỉ `total` lượt ĐẦU TIÊN sau khi cài app, không bao giờ hồi
//   total 0        : không có lượt Premium miễn phí nào
// Không đọc được server -> dùng cấu hình lần trước (file), chưa có thì mặc định.
// Lượt đã dùng lưu trong DocumentDir: { day, used (của ngày `day`), lifetime }.
// `lifetime` đếm trọn đời (gỡ app = mất file = cấp lại, đúng nghĩa "sau khi tải").
export const DEFAULT_TRIAL_TOTAL = 3;
const DEFAULT_QUOTA = { mode: 'daily', total: DEFAULT_TRIAL_TOTAL };
const TRIAL_FILE = Dirs.DocumentDir + '/premium-trial.json';
const QUOTA_FILE = Dirs.DocumentDir + '/ai-quota.json';

// Ngày theo giờ máy dạng YYYY-MM-DD (không dùng UTC: VN lệch 7 giờ).
function todayKey() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function normalizeQuota(q) {
  if (!q || typeof q !== 'object') return null;
  const total = Math.floor(Number(q.total));
  if (!Number.isFinite(total) || total < 0) return null;
  return { mode: q.mode === 'install' ? 'install' : 'daily', total };
}

async function readJSON(file) {
  try {
    if (await FileSystem.exists(file)) {
      return JSON.parse(await FileSystem.readFile(file, 'utf8'));
    }
  } catch (_) {}
  return null;
}

async function writeJSON(file, data) {
  try {
    await FileSystem.writeFile(file, JSON.stringify(data), 'utf8');
  } catch (_) {}
}

// Hỏi server cấu hình lượt; lỗi/thiếu field -> null (giữ cấu hình đang có).
async function fetchQuota() {
  try {
    const r = await fetch(`${API_BASE}/appConfig`, {
      headers: { Accept: 'application/json' },
    });
    const cfg = await r.json();
    return normalizeQuota(cfg?.aiQuota);
  } catch (_) {
    return null;
  }
}

async function readCounter() {
  const d = await readJSON(TRIAL_FILE);
  const num = v => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  };
  const used = num(d?.used);
  return {
    day: typeof d?.day === 'string' ? d.day : null,
    used,
    // File bản cũ chưa có lifetime -> lấy tạm số lượt đã dùng của ngày đó.
    lifetime: d?.lifetime != null ? num(d.lifetime) : used,
  };
}

// Số lượt đã dùng tính theo chế độ hiện tại.
function usedFor(counter, mode) {
  if (mode === 'install') return counter.lifetime;
  return counter.day === todayKey() ? counter.used : 0;
}

function usePremiumTrial() {
  const [quota, setQuota] = useState(DEFAULT_QUOTA);
  // Khởi tạo = ĐÃ DÙNG HẾT: trước khi đọc xong file thì không cấp lượt premium,
  // tránh trường hợp user bấm gửi ngay lúc mở app và được dùng lố.
  const [trialUsed, setTrialUsed] = useState(Number.MAX_SAFE_INTEGER);
  const [trialLoaded, setTrialLoaded] = useState(false);
  const quotaRef = useRef(DEFAULT_QUOTA);
  const counterRef = useRef({ day: null, used: 0, lifetime: 0 });

  const applyQuota = useCallback(q => {
    quotaRef.current = q;
    setQuota(q);
    setTrialUsed(usedFor(counterRef.current, q.mode));
  }, []);

  const reload = useCallback(async () => {
    const [counter, cachedQuota] = await Promise.all([
      readCounter(),
      readJSON(QUOTA_FILE),
    ]);
    counterRef.current = counter;
    applyQuota(normalizeQuota(cachedQuota) || quotaRef.current);
    setTrialLoaded(true);
    // Cấu hình mới nhất từ server (không chặn: đã có bản cache để dùng ngay).
    const fresh = await fetchQuota();
    if (fresh) {
      applyQuota(fresh);
      writeJSON(QUOTA_FILE, fresh);
    }
  }, [applyQuota]);

  // Đọc khi mở app + mỗi lần quay lại app (lấy cấu hình mới của admin, và app
  // để nền qua đêm vẫn được cấp lượt của ngày mới).
  useEffect(() => {
    reload();
    const sub = AppState.addEventListener('change', st => {
      if (st === 'active') reload();
    });
    return () => sub.remove();
  }, [reload]);

  // Trừ 1 lượt. Trả về số lượt còn lại sau khi trừ.
  const consumeTrial = useCallback(async () => {
    const today = todayKey();
    const c = counterRef.current;
    const next = {
      day: today,
      used: (c.day === today ? c.used : 0) + 1,
      lifetime: c.lifetime + 1,
    };
    counterRef.current = next;
    const { mode, total } = quotaRef.current;
    const used = usedFor(next, mode);
    setTrialUsed(used);
    await writeJSON(TRIAL_FILE, next);
    return Math.max(0, total - used);
  }, []);

  return {
    trialMode: quota.mode,
    trialTotal: quota.total,
    trialUsed: Math.min(trialUsed, quota.total),
    trialRemaining: Math.max(0, quota.total - trialUsed),
    trialLoaded,
    consumeTrial,
  };
}

const DEFAULT_VALUE = {
  ready: false,
  iapAvailable: IAP_AVAILABLE,
  isPremium: false,
  plan: null, // 'monthly' | 'yearly' | null
  planLabel: '',
  expiryDate: null, // Date | null — ngày Premium hết hiệu lực (kỳ hiện tại)
  expiryEstimated: false, // true: Android tự tính (store không trả ngày hết hạn)
  autoRenew: null, // true: tự gia hạn | false: đã huỷ gia hạn | null: không rõ
  loading: true,
  purchasing: false,
  plans: PLANS.map(p => ({ ...p, displayPrice: p.priceFallback })),
  // Dùng thử
  trialMode: 'daily',
  trialTotal: DEFAULT_TRIAL_TOTAL,
  trialUsed: DEFAULT_TRIAL_TOTAL,
  trialRemaining: 0,
  trialLoaded: false,
  consumeTrial: async () => 0,
  // true khi được phép gọi model chất lượng cao (đã mua HOẶC còn lượt dùng thử)
  canUsePremium: false,
  buy: async () => {},
  restore: async () => {},
  refresh: async () => {},
};

const SubscriptionContext = createContext(DEFAULT_VALUE);

export const useSubscription = () => useContext(SubscriptionContext);

const NO_ENTITLEMENT = {
  isPremium: false,
  plan: null,
  planLabel: '',
  expiryDate: null,
  expiryEstimated: false,
  autoRenew: null,
};

// Android (Google Play Billing) không trả ngày hết hạn cho client, chỉ có
// transactionDate = lúc mua lần đầu. Kỳ hạn hiện tại = mốc mua cộng dồn từng
// tháng/năm cho tới khi vượt qua hôm nay (ngày cuối tháng bị kẹp như Google:
// mua 31/01 -> kỳ sau 28/02). Chỉ là ước tính, nguồn chính xác là Play API.
function estimateAndroidExpiry(transactionDate, isYearly) {
  if (!transactionDate) return null;
  const start = new Date(transactionDate);
  const now = Date.now();
  for (let k = 1; k <= 1200; k++) {
    const months = isYearly ? 12 * k : k;
    const y = start.getFullYear() + Math.floor((start.getMonth() + months) / 12);
    const m = (start.getMonth() + months) % 12;
    const lastDay = new Date(y, m + 1, 0).getDate();
    const next = new Date(start);
    next.setFullYear(y, m, Math.min(start.getDate(), lastDay));
    if (next.getTime() > now) return next;
  }
  return null;
}

// Chuyển danh sách subscription đang hoạt động (từ store) thành entitlement.
function deriveEntitlement(activeSubs) {
  if (!activeSubs || activeSubs.length === 0) return NO_ENTITLEMENT;
  const active = activeSubs.find(s => s.isActive) || activeSubs[0];
  const id = active.currentPlanId || active.productId || '';
  const isYearly = id.includes('year');
  const expiryMs = active.expirationDateIOS; // iOS: ms timestamp; Android: undefined
  const expiryDate = expiryMs
    ? new Date(expiryMs)
    : estimateAndroidExpiry(active.transactionDate, isYearly);
  const autoRenew =
    active.renewalInfoIOS?.willAutoRenew ?? active.autoRenewingAndroid ?? null;
  return {
    isPremium: true,
    plan: isYearly ? 'yearly' : 'monthly',
    planLabel: planLabelFromId(id),
    expiryDate,
    expiryEstimated: !expiryMs && !!expiryDate,
    autoRenew,
  };
}

// Entitlement đọc từ cache file (expiryDate lưu dạng ms).
const entitlementFromCache = c => ({
  ...NO_ENTITLEMENT,
  isPremium: c.isPremium,
  plan: c.plan,
  planLabel: c.planLabel || '',
  expiryDate: c.expiryDate ? new Date(c.expiryDate) : null,
  expiryEstimated: !!c.expiryEstimated,
  autoRenew: c.autoRenew ?? null,
});

// ── Provider khi CÓ react-native-iap ────────────────────────────────────────
function IapProvider({ children }) {
  const [entitlement, setEntitlement] = useState(NO_ENTITLEMENT);
  const [plans, setPlans] = useState(
    PLANS.map(p => ({ ...p, displayPrice: p.priceFallback })),
  );
  const [loading, setLoading] = useState(true);
  const [purchasing, setPurchasing] = useState(false);
  const didInit = useRef(false);
  const trial = usePremiumTrial();

  const applyEntitlement = useCallback(async ent => {
    setEntitlement(ent);
    await writeCache({
      isPremium: ent.isPremium,
      plan: ent.plan,
      planLabel: ent.planLabel,
      expiryDate: ent.expiryDate ? ent.expiryDate.getTime() : null,
      expiryEstimated: ent.expiryEstimated,
      autoRenew: ent.autoRenew,
    });
  }, []);

  const {
    connected,
    subscriptions,
    fetchProducts,
    requestPurchase,
    finishTransaction,
    getActiveSubscriptions,
    restorePurchases,
  } = RNIap.useIAP({
    onPurchaseSuccess: async purchase => {
      try {
        // Hoàn tất giao dịch để store không phát lại (Android tự hoàn tiền sau 3 ngày nếu không finish).
        await finishTransaction({ purchase, isConsumable: false });
      } catch (e) {
        console.warn('[Subscription] finishTransaction lỗi:', e?.message);
      }
      await refreshEntitlement();
      setPurchasing(false);
    },
    onPurchaseError: err => {
      setPurchasing(false);
      if (err?.code !== 'E_USER_CANCELLED' && err?.code !== 'user-cancelled') {
        Alert.alert('Không thể thanh toán', err?.message || 'Đã có lỗi xảy ra.');
      }
    },
    onError: e => {
      console.warn('[Subscription] IAP error:', e?.message);
      // Không kết nối được store (máy không có Google Play/emulator, mất mạng):
      // useEffect khởi tạo bên dưới sẽ không bao giờ chạy -> phải tự tắt loading,
      // nếu không màn Cài đặt quay vòng mãi.
      setLoading(false);
    },
  });

  const refreshEntitlement = useCallback(async () => {
    try {
      const active = await getActiveSubscriptions(SUBSCRIPTION_SKUS);
      await applyEntitlement(deriveEntitlement(active));
    } catch (e) {
      console.warn('[Subscription] refresh lỗi:', e?.message);
    }
  }, [getActiveSubscriptions, applyEntitlement]);

  // Đọc cache ngay khi mount để hiển thị nhanh.
  useEffect(() => {
    readCache().then(c => {
      if (c && c.isPremium) setEntitlement(entitlementFromCache(c));
    });
  }, []);

  // Khi kết nối store xong: lấy giá sản phẩm + đọc lại entitlement.
  // KHÔNG gọi restorePurchases() trên iOS ở đây: nó chạy AppStore.sync(), và Apple
  // thiết kế hàm này luôn bắt xác thực lại Apple ID -> popup đăng nhập ngay khi mở
  // app. Apple yêu cầu chỉ sync khi người dùng chủ động bấm khôi phục (PaywallModal).
  // getActiveSubscriptions đọc transaction đã có trên máy nên vẫn nhận đúng gói
  // đang active mà không cần đăng nhập.
  useEffect(() => {
    if (!connected || didInit.current) return;
    didInit.current = true;
    (async () => {
      try {
        await fetchProducts({ skus: SUBSCRIPTION_SKUS, type: 'subs' });
        // Android: restore im lặng, không hỏi tài khoản -> giữ để survive reinstall.
        if (Platform.OS === 'android') {
          await restorePurchases();
        }
      } catch (e) {
        console.warn('[Subscription] init lỗi:', e?.message);
      }
      await refreshEntitlement();
      setLoading(false);
    })();
  }, [connected, fetchProducts, restorePurchases, refreshEntitlement]);

  // Ghép giá bản địa hoá từ store vào danh sách gói hiển thị.
  useEffect(() => {
    if (!subscriptions || subscriptions.length === 0) return;
    setPlans(
      PLANS.map(p => {
        const s = subscriptions.find(x => x.id === p.sku);
        const androidPrice =
          s?.subscriptionOfferDetailsAndroid?.[0]?.pricingPhases
            ?.pricingPhaseList?.[0]?.formattedPrice;
        return {
          ...p,
          displayPrice: s?.displayPrice || androidPrice || p.priceFallback,
          offerToken: s?.subscriptionOfferDetailsAndroid?.[0]?.offerToken,
        };
      }),
    );
  }, [subscriptions]);

  const buy = useCallback(
    async sku => {
      if (!connected) {
        Alert.alert('Chưa sẵn sàng', 'Chưa kết nối được cửa hàng. Thử lại sau.');
        return;
      }
      const sub = subscriptions.find(s => s.id === sku);
      // Nếu store chưa trả về sản phẩm này thì requestPurchase chắc chắn lỗi
      // "sku-not-found" → chặn sớm và báo đúng nguyên nhân.
      if (!sub) {
        Alert.alert(
          'Sản phẩm chưa sẵn sàng',
          `Cửa hàng chưa trả về gói "${sku}". Kiểm tra: sản phẩm đã tạo & Active trên Google Play/App Store chưa, app đã ở track Internal testing chưa, tài khoản đã là tester chưa (sản phẩm mới tạo có thể cần vài giờ để hiển thị).`,
        );
        return;
      }
      const offerToken =
        sub?.subscriptionOfferDetailsAndroid?.[0]?.offerToken;
      try {
        setPurchasing(true);
        await requestPurchase({
          type: 'subs',
          request: {
            apple: { sku },
            google: {
              skus: [sku],
              ...(offerToken
                ? { subscriptionOffers: [{ sku, offerToken }] }
                : {}),
            },
          },
        });
        // Kết quả trả về qua onPurchaseSuccess / onPurchaseError.
      } catch (e) {
        setPurchasing(false);
        Alert.alert('Không thể thanh toán', e?.message || 'Đã có lỗi xảy ra.');
      }
    },
    [connected, subscriptions, requestPurchase],
  );

  const restore = useCallback(async () => {
    try {
      setLoading(true);
      await restorePurchases();
      await refreshEntitlement();
    } finally {
      setLoading(false);
    }
  }, [restorePurchases, refreshEntitlement]);

  const value = {
    ready: connected,
    iapAvailable: true,
    isPremium: entitlement.isPremium,
    plan: entitlement.plan,
    planLabel: entitlement.planLabel,
    expiryDate: entitlement.expiryDate,
    expiryEstimated: entitlement.expiryEstimated,
    autoRenew: entitlement.autoRenew,
    loading,
    purchasing,
    plans,
    ...trial,
    canUsePremium: entitlement.isPremium || trial.trialRemaining > 0,
    buy,
    restore,
    refresh: refreshEntitlement,
  };

  return (
    <SubscriptionContext.Provider value={value}>
      {children}
    </SubscriptionContext.Provider>
  );
}

// ── Provider dự phòng khi KHÔNG có react-native-iap (không crash app) ────────
function FallbackProvider({ children }) {
  const [entitlement, setEntitlement] = useState(NO_ENTITLEMENT);
  const trial = usePremiumTrial();

  useEffect(() => {
    readCache().then(c => {
      if (c && c.isPremium) setEntitlement(entitlementFromCache(c));
    });
  }, []);

  const notReady = useCallback(() => {
    Alert.alert(
      'Tính năng chưa sẵn sàng',
      'Thanh toán trong ứng dụng chưa khả dụng trên bản build này. Vui lòng cập nhật ứng dụng.',
    );
  }, []);

  const value = {
    ...DEFAULT_VALUE,
    ready: false,
    iapAvailable: false,
    loading: false,
    isPremium: entitlement.isPremium,
    plan: entitlement.plan,
    planLabel: entitlement.planLabel,
    expiryDate: entitlement.expiryDate,
    expiryEstimated: entitlement.expiryEstimated,
    autoRenew: entitlement.autoRenew,
    ...trial,
    canUsePremium: entitlement.isPremium || trial.trialRemaining > 0,
    buy: notReady,
    restore: notReady,
    refresh: async () => {},
  };

  return (
    <SubscriptionContext.Provider value={value}>
      {children}
    </SubscriptionContext.Provider>
  );
}

export const SubscriptionProvider = IAP_AVAILABLE ? IapProvider : FallbackProvider;
