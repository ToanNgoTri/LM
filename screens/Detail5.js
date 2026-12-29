import {
  View,
  ScrollView,
  FlatList,
  TouchableOpacity,
  Keyboard,
  Alert,
  Animated,
  Dimensions,
  Modal,
  Image,
  KeyboardAvoidingView,
  ActivityIndicator,
  Pressable,
  Vibration,
  Platform,
  LayoutAnimation,
  InteractionManager,
} from 'react-native';
import React, { useState, useEffect, useRef } from 'react';
import { API_BASE } from '../utils/apiConfig';
import { useRoute, useNavigation } from '@react-navigation/native';
import Clipboard from '@react-native-clipboard/clipboard';
import Toast from 'react-native-toast-message';

import Ionicons from '@react-native-vector-icons/ionicons';
// import {ModalStatus} from '../App';
import { useSelector, useDispatch } from 'react-redux';
import { useNetInfo } from '@react-native-community/netinfo';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  FUNCTION_TAB_CONTENT_HEIGHT,
  useBottomBarInset,
} from '../hooks/useTabBarHeight';
import { loadSuggestMap } from './suggestCache';
import {
  BOOKMARKS_FILE,
  DOWNLOADED_FILE,
  ORDER_FILE,
  readUserJson,
  readUserSettings,
  updateUserSettings,
  writeUserJson,
} from '../storage/userFiles';
import { Text, TextInput, useTheme, useThemedStyles } from '../theme';
import { LawTable } from './components/LawTable';
import { isAppendixKey, parseAppendixTitle } from '../utils/lawAppendix';
import { articleNo } from '../utils/lawLinks';
import {
  hasTableMarks,
  indexTables,
  splitTableSegments,
  stripTableMarks,
} from '../utils/lawTables';
let TopUnitCount; // là đơn vị lớn nhất vd là 'phần thứ' hoặc chươn

let sumChapterArray = []; // array mà mỗi phần tử là 'phần thứ...' có tổng bn chương
sumChapterArray[0] = 0;
let sumChapterPrevious; // sum cộng dồn các phần trư của các chương trong luật có phần thứ

let eachSectionWithChapter = [];
//lineHeight trong lines phải luôn nhỏ hơn trong highlight và View Hightlight

/* ------------------------------------------------------------------ */
/* Đọc/ghi danh sách Điều đã ghi nhớ theo <screen> (dùng chung)        */
/* ------------------------------------------------------------------ */
async function loadBookmarksFile(screen) {
  const all = (await readUserJson(BOOKMARKS_FILE, {})) || {};
  return all[screen] || [];
}

async function saveBookmarksFile(screen, listBookmark) {
  const all = (await readUserJson(BOOKMARKS_FILE, {})) || {};
  if (listBookmark.length === 0) {
    delete all[screen];
  } else {
    all[screen] = listBookmark;
  }
  await writeUserJson(BOOKMARKS_FILE, all);
}

/* ------------------------------------------------------------------ */
/* Cỡ chữ nội dung văn bản (ghi nhớ ở client trong SETTINGS_FILE)      */
/* ------------------------------------------------------------------ */
const FONT_DEFAULT = 14;
const FONT_MIN = 11;
const FONT_MAX = 26;

const clampFontSize = v => Math.min(FONT_MAX, Math.max(FONT_MIN, v));

// Cỡ chữ người dùng tự chọn ở màn này; null = chưa chọn -> theo cỡ chữ toàn app.
async function loadFontSize() {
  const s = await readUserSettings();
  const v = Number(s.fontSize);
  return v >= FONT_MIN && v <= FONT_MAX ? v : null;
}

// null -> xoá giá trị riêng, quay về theo cỡ chữ toàn app.
function saveFontSize(fontSize) {
  return updateUserSettings({ fontSize: fontSize ?? undefined });
}

// Định dạng ngày dd/mm/yyyy; ngày rỗng/sai -> '' (Intl.format ném RangeError
// với Invalid Date nên phải kiểm tra trước).
function formatDateVN(value) {
  if (!value) return '';
  const d = new Date(value);
  if (isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(d);
}

/* ------------------------------------------------------------------ */
/* Panel trượt bên phải: Mục lục (article) HOẶC danh sách Ghi nhớ.     */
/* Tách riêng để state gõ-tìm (inputSearchArtical) và ghi-nhớ chỉ      */
/* render lại panel này, KHÔNG render lại toàn bộ thân văn bản.        */
/* ------------------------------------------------------------------ */
function SidePanel({
  mode, // 'article' | 'bookmark'
  positions, // positionYArrArtical: [{ "Điều...": y }]
  transX,
  Opacity,
  widthDevice,
  insets,
  onClose, // đóng panel (có animation)
  onSelect, // (yArray) => cuộn tới vị trí
  bookmarks, // <-- mới
  onToggleBookmark, // <-- mới
  inputSearchArtical,
  setInputSearchArtical,
}) {
  const { colors, isDark } = useTheme();
  const styles = useThemedStyles(makeStyles);
  // thanh tiêu đề panel: nền đen ở bản sáng như cũ
  const panelHeaderBg = isDark ? '#2A2A48' : '#000000';
  const panelHeaderText = isDark ? colors.text : colors.textInverse;
  // Chiều cao thanh chức năng để panel dừng đúng phía trên nó.
  const functionTabHeight = FUNCTION_TAB_CONTENT_HEIGHT + useBottomBarInset();
  // const [inputSearchArtical, setInputSearchArtical] = useState('');
  const textInputArticle = useRef(null);

  const SearchArticalResult = positions.filter(item => {
    let abc = inputSearchArtical;
    abc = inputSearchArtical.replace(/\(/gim, '\\(');
    abc = abc.replace(/\)/gim, '\\)');
    return Object.keys(item)[0].match(new RegExp(abc, 'igm'));
  });

  const dataList = (
    mode === 'bookmark'
      ? positions.filter(o => bookmarks.includes(Object.keys(o)[0]))
      : SearchArticalResult || positions
  ).filter(k => Object.keys(k)[0] !== ' ');

  const renderItem = ({ item }) => {
    const title = Object.keys(item)[0];
    const isMarked = bookmarks.includes(title);
    return (
      <View
        style={{
          ...styles.listItem,
          flexDirection: 'row',
          alignItems: 'center',
        }}
      >
        <TouchableOpacity
          style={{ flex: 1 }}
          onPress={() => onSelect(Object.values(item))}
        >
          <Text style={styles.listItemText}>{title}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={() => onToggleBookmark(title)}
          style={{
            paddingLeft: 4,
            paddingRight: 10,
            justifyContent: 'center',
            alignItems: 'center',
          }}
        >
          <Ionicons
            name={isMarked ? 'star' : 'star-outline'}
            style={{
              fontSize: 20,
              color: isMarked ? colors.star : colors.textMuted,
            }}
          ></Ionicons>
        </TouchableOpacity>
      </View>
    );
  };

  return (
    <>
      <Animated.View
        style={{
          backgroundColor: isDark ? '#000000' : 'rgb(245,245,247)',
          left: 0,
          right: 0,
          top: 0,
          bottom: 0,
          display: 'flex',
          position: 'absolute',
          opacity: Opacity,
        }}
      >
        <TouchableOpacity //overlay
          style={{
            left: 0,
            right: 0,
            top: 0,
            bottom: 0,
            display: 'flex',
            position: 'absolute',
          }}
          onPress={onClose}
        ></TouchableOpacity>
      </Animated.View>

      <Animated.View
        style={{
          ...styles.listArticle,
          width: (widthDevice / 100) * 60,
          transform: [{ translateX: transX }],
          marginBottom: functionTabHeight,
          marginTop: insets.top + 50,
        }}
      >
        <View
          style={{
            flexDirection: 'row',
            backgroundColor: panelHeaderBg,
            height: 50,
            justifyContent: 'center',
            ...(isDark && {
              borderBottomWidth: 2,
              borderBottomColor: colors.accent,
            }),
          }}
        >
          {mode === 'article' ? (
            <>
              <TextInput
                ref={textInputArticle}
                onChangeText={text => setInputSearchArtical(text)}
                selectTextOnFocus={true}
                value={inputSearchArtical}
                style={{
                  paddingLeft: 10,
                  paddingRight: 10,
                  color: panelHeaderText,
                  width: '85%',
                  alignItems: 'center',
                }}
                placeholder=" Nhập từ điều luật ..."
                placeholderTextColor={colors.placeholder}
              ></TextInput>
              <TouchableOpacity
                onPress={() => {
                  setInputSearchArtical('');
                  textInputArticle.current.focus();
                }}
                style={{
                  width: '15%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {inputSearchArtical && (
                  <Text
                    style={{
                      height: 20,
                      width: 20,
                      color: colors.textInverse,
                      textAlign: 'center',
                      verticalAlign: 'middle',
                      backgroundColor: colors.textMuted,
                      borderRadius: 25,
                    }}
                  >
                    X
                  </Text>
                )}
              </TouchableOpacity>
            </>
          ) : (
            <Text
              style={{
                textAlign: 'center',
                padding: 10,
                color: panelHeaderText,
                fontWeight: 'bold',
                fontSize: 20,
                fontFamily: 'Inter-Bold',
              }}
            >
              Danh sách ghi nhớ
            </Text>
          )}
        </View>

        <FlatList
          style={{ flex: 1 }}
          data={dataList}
          keyExtractor={(item, i) => `${i}SearchArtical`}
          keyboardShouldPersistTaps="handled"
          // ListHeaderComponent={<View style={{ height: 7 }} />}
          renderItem={renderItem}
          initialNumToRender={15}
          maxToRenderPerBatch={12}
          windowSize={7}
          removeClippedSubviews={true}
        />
      </Animated.View>
    </>
  );
}

export function Detail5() {
  const [tittleArray, setTittleArray] = useState([]); // đây là 'phần thứ...' hoặc chương (nói chung là section cao nhất)

  const [tittleArray2, setTittleArray2] = useState([]); // nếu có 'phần thứ...' thì đây sẽ là chương
  // đề mục BÊN TRONG phụ lục (Chương / Quy trình / Mẫu số…) đang thu gọn — id `p-i-…`
  const [appendixClosed, setAppendixClosed] = useState([]);

  const [positionYArr, setPositionYArr] = useState([]); // tập hợp pos Y Search
  const [positionYArrArtical, setPositionYArrArtical] = useState([]);
  const [showArticle, setShowArticle] = useState(false);

  const currentYRef = useRef(0); // vị trí scroll hiện tại; chỉ đọc trong callback đo -> dùng ref để KHÔNG re-render mỗi khung hình cuộn

  const [currentSearchPoint, setCurrentSearchPoint] = useState(1); // thứ tự kết quả search đang trỏ tới

  const [modalStatus, setModalStatus] = useState(false);

  const [selectedDieuId, setSelectedDieuId] = useState('none'); // mã điều đang chọn (duy nhất theo vị trí)

  const [selectedClauses, setSelectedClauses] = useState([]); // các khoản đang chọn: [{ idx, text }]

  // ref phản ánh lựa chọn hiện tại -> tránh đọc state cũ (stale) khi nhấn nhanh nhiều khoản
  const selectedRef = useRef({ dieuId: 'none', clauses: [] });

  const [exists, setExists] = useState(false);

  const [panelMode, setPanelMode] = useState('article'); // 'article' | 'bookmark'

  const [inputSearchArtical, setInputSearchArtical] = useState('');

  const { colors, isDark, fontScale } = useTheme();
  const styles = useThemedStyles(makeStyles);

  // Cỡ chữ nội dung; lineHeight scale theo cùng tỉ lệ với mặc định (14 -> 23)
  // để giữ quy tắc lineHeight của lines không lớn hơn highlight.
  // customFontSize: cỡ người dùng tự chỉnh bằng A-/A+ (null = chưa chỉnh) ->
  // khi chưa chỉnh thì theo cỡ chữ toàn app (FONT_DEFAULT * fontScale).
  // Chữ nội dung dùng noScale để không bị nhân fontScale thêm lần nữa.
  const [customFontSize, setCustomFontSize] = useState(null);
  const fontSize =
    customFontSize ?? clampFontSize(Math.round(FONT_DEFAULT * fontScale));
  const [showFontPanel, setShowFontPanel] = useState(false);
  const lineHeight = Math.round((fontSize * 23) / FONT_DEFAULT);
  const dieuLineHeight = Math.round((fontSize * 22) / FONT_DEFAULT);
  // Modal "Thông tin chi tiết" theo cùng cỡ chữ với nội dung (mặc định 14:
  // tiêu đề 15, nội dung 14, như trước khi có chỉnh cỡ chữ).
  const modalStyles = {
    ModalInfoTitle: { ...styles.ModalInfoTitle, fontSize: fontSize + 1 },
    ModalInfoContent: { ...styles.ModalInfoContent, fontSize },
    ModalInfoContentLawRelated: {
      ...styles.ModalInfoContentLawRelated,
      fontSize,
    },
  };

  useEffect(() => {
    loadFontSize().then(setCustomFontSize);
  }, []);

  function changeFontSize(next) {
    const v = clampFontSize(next);
    if (v === fontSize) return;
    setCustomFontSize(v);
    saveFontSize(v);
  }

  // "Mặc định": bỏ cỡ riêng, quay về theo cỡ chữ toàn app
  function resetFontSize() {
    if (customFontSize == null) return;
    setCustomFontSize(null);
    saveFontSize(null);
  }

  const dispatch = useDispatch();

  const route = useRoute();

  const navigation = useNavigation();

  const netInfo = useNetInfo();
  let internetConnected = netInfo.isConnected;

  const [bookmarks, setBookmarks] = useState([]);
  const bookmarksRef = useRef([]);

  useEffect(() => {
    loadBookmarksFile(route.params.screen).then(list => {
      bookmarksRef.current = list;
      setBookmarks(list);
    });
  }, [route.params.screen]);

  function toggleBookmark(title) {
    const cur = bookmarksRef.current;
    const next = cur.includes(title)
      ? cur.filter(t => t !== title)
      : [...cur, title];
    bookmarksRef.current = next;
    setBookmarks(next);
    saveBookmarksFile(route.params.screen, next);
    Vibration.vibrate(20);
  }

  // Tiêu đề điều + nút sao (ngay sau chữ cuối), dùng chung cho a / b / c.
  // Tiêu đề tự nhận chạm (Text onPress/onLongPress) thay vì bọc Pressable để
  // cha không tranh cú chạm với sao; sao là <Text> lồng nên không có hitSlop ->
  // nới vùng bấm bằng icon to + khoảng trắng không ngắt (NBSP) hai bên.
  function renderDieuHeader(dieuId, title, clauses, label) {
    const isMarked = bookmarks.includes(title);
    return (
      <Text
        noScale
        onLongPress={() => selectWholeDieu(dieuId, title, clauses)}
        onPress={() => pressDieu(dieuId, title, clauses)}
        suppressHighlighting={true}
        style={[
          styles.dieu,
          { fontSize, lineHeight: dieuLineHeight },
          isDieuSelected(dieuId) ? styles.copiedBg : null,
          title === jumpTitle ? styles.jumpBg : null,
        ]}
      >
        {highlight(label, valueInput, true)}
        <Text
          onPress={() => toggleBookmark(title)}
          suppressHighlighting={true}
        >
          {'   '}
          <Ionicons
            name={isMarked ? 'star' : 'star-outline'}
            style={{
              fontSize: 20,
              color: isMarked ? colors.star : colors.textMuted,
            }}
          />
          {'   '}
        </Text>
      </Text>
    );
  }

  async function StoreInternal() {
    // Đọc kèm giá trị mặc định: nếu một trong hai file bị mất hoặc hỏng thì
    // dựng lại từ đầu thay vì ném lỗi (trước đây order.txt được đọc thẳng,
    // không kiểm tra tồn tại -> mất file là hỏng cả thao tác tải).
    const contentObject = (await readUserJson(DOWNLOADED_FILE, {})) || {};
    const orderRaw = await readUserJson(ORDER_FILE, []);
    const orderArray = Array.isArray(orderRaw) ? orderRaw : [];

    contentObject[route.params.screen] = {
      Content: Content,
      Info: Info,
      Tables: Object.values(Tables),
    };

    // Không thêm trùng: order.txt có thể còn mục cũ khi downloaded.txt hỏng.
    const already = orderArray.some(
      item => Object.keys(item)[0] === route.params.screen,
    );
    if (!already) orderArray.push({ [route.params.screen]: Info });

    await writeUserJson(DOWNLOADED_FILE, contentObject);
    await writeUserJson(ORDER_FILE, orderArray);
  }

  async function DeleteInternal() {
    const contentObject = (await readUserJson(DOWNLOADED_FILE, {})) || {};
    delete contentObject[route.params.screen];
    await writeUserJson(DOWNLOADED_FILE, contentObject);

    const orderRaw = await readUserJson(ORDER_FILE, []);
    const orderArray = Array.isArray(orderRaw) ? orderRaw : [];
    await writeUserJson(
      ORDER_FILE,
      orderArray.filter(item => Object.keys(item)[0] !== route.params.screen),
    );

    // dọn luôn danh sách ghi nhớ của luật này
    const allBookmarks = await readUserJson(BOOKMARKS_FILE, null);
    if (allBookmarks) {
      delete allBookmarks[route.params.screen];
      await writeUserJson(BOOKMARKS_FILE, allBookmarks);
    }
  }

  const animatedForNavi = useRef(new Animated.Value(0)).current;

  // ── Panel Mục lục/Ghi nhớ: trượt nhanh + hẹn ẩn HUỶ ĐƯỢC ─────────────────
  // Trước đây mỗi nút gọi setTimeout(setShowArticle(false), 600) không lưu lại.
  // Nếu panel chưa thu xong mà người dùng bấm mở chức năng khác, cái hẹn cũ vẫn
  // nổ và tắt mất panel vừa mở (hoặc gỡ panel giữa lúc đang trượt) -> lỗi.
  // Giờ: chỉ giữ MỘT hẹn ẩn, mở panel là huỷ hẹn; animation cũ bị stop trước
  // khi chạy animation mới nên không giật/chồng nhau.
  const PANEL_DURATION = 220;
  const hidePanelTimer = useRef(null);
  const cancelHidePanel = () => {
    if (hidePanelTimer.current) {
      clearTimeout(hidePanelTimer.current);
      hidePanelTimer.current = null;
    }
  };
  const hidePanelLater = (delay = PANEL_DURATION) => {
    cancelHidePanel();
    hidePanelTimer.current = setTimeout(() => {
      hidePanelTimer.current = null;
      setShowArticle(false);
    }, delay);
  };
  const animateNavi = (toValue, duration = PANEL_DURATION) => {
    animatedForNavi.stopAnimation();
    Animated.timing(animatedForNavi, {
      toValue,
      duration,
      useNativeDriver: false,
    }).start();
  };
  useEffect(() => cancelHidePanel, []);

  const insets = useSafeAreaInsets(); // lất chiều cao để manu top iphone

  // Phần safe-area thanh chức năng cần chừa + chiều cao thật của nó.

  const bottomInset = useBottomBarInset();

  const functionTabHeight = FUNCTION_TAB_CONTENT_HEIGHT + bottomInset;

  // Chỉ nâng thanh tìm kiếm lên đỉnh bàn phím (thay cho KeyboardAvoidingView
  // bọc cả màn hình: nó đẩy cả layout lên, lộ khoảng nền đen phía dưới).
  // Phần đáy màn hình bàn phím đang chiếm (0 = đóng). Dùng state, không dùng
  // Animated: trên Android (Fabric) giá trị Animated JS không được vẽ/bị mất
  // khi render lại -> thanh tìm kiếm nằm dưới bàn phím.
  const [keyboardInset, setKeyboardInset] = useState(0);
  const screenRef = useRef(null); // khung màn hình, mốc để đo phần bị che
  const keyboardTopRef = useRef(null); // đỉnh bàn phím (null = đang đóng)

  // Android: đo phần khung màn hình bị bàn phím CHE THẬT, không lấy chiều cao
  // cửa sổ trừ đỉnh bàn phím. Có máy (Android 14 trở xuống) tự co cửa sổ khi
  // bàn phím mở -> đáy khung đã nằm trên bàn phím, nâng thêm là cộng đôi,
  // thanh tìm kiếm lơ lửng giữa màn hình. Máy edge-to-edge (Android 15+) không
  // co -> phần che đúng bằng bàn phím.
  const measureKeyboardOverlap = apply => {
    screenRef.current?.measureInWindow((_x, y, _w, h) => {
      const top = keyboardTopRef.current;
      if (top == null) return; // bàn phím đã đóng trong lúc đo
      const overlap = y + h - top;
      apply(overlap > 1 ? overlap : 0);
    });
  };

  // Khung có thể co SAU sự kiện keyboardDidShow -> đo lại. Chỉ cho giảm: lúc
  // bàn phím đóng, khung giãn ra trước keyboardDidHide, không được nâng thanh.
  const onScreenLayout = () => {
    if (Platform.OS !== 'android' || keyboardTopRef.current == null) return;
    measureKeyboardOverlap(overlap =>
      setKeyboardInset(prev => Math.min(prev, overlap)),
    );
  };

  useEffect(() => {
    const isIOS = Platform.OS === 'ios';
    const update = (value, e) => {
      if (isIOS && e?.duration) {
        LayoutAnimation.configureNext(
          LayoutAnimation.create(e.duration, LayoutAnimation.Types.keyboard),
        );
      }
      setKeyboardInset(value);
    };
    const showSub = Keyboard.addListener(
      isIOS ? 'keyboardWillShow' : 'keyboardDidShow',
      e => {
        // Tính từ đỉnh bàn phím (screenY), không từ height: Android
        // (edge-to-edge) trả height KHÔNG gồm thanh điều hướng -> thiếu.
        const top = e.endCoordinates.screenY;
        keyboardTopRef.current = top;
        if (isIOS) {
          update(Math.max(0, Dimensions.get('window').height - top), e);
        } else {
          measureKeyboardOverlap(setKeyboardInset);
        }
      },
    );
    const hideSub = Keyboard.addListener(
      isIOS ? 'keyboardWillHide' : 'keyboardDidHide',
      e => {
        keyboardTopRef.current = null;
        update(0, e);
      },
    );
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  const list = useRef(null);
  const textInputFind = useRef(null);
  const [valueInput, setValueInput] = useState('');
  const [find, setFind] = useState(); // hiển thị trường tìm kiếm

  const [input, setInput] = useState(route.params ? route.params.input : '');

  const [go, setGo] = useState(false); // tạo thay đổi layout để View highlight có thể lấy đúng vị trí Y

  const [Content, setContent] = useState([]);
  const [Info, setInfo] = useState({});
  const [Tables, setTables] = useState({}); // { id: bảng } từ field `tables` của văn bản
  const [suggestMap, setSuggestMap] = useState({}); // { _id: tên } để rà lawRelated

  useEffect(() => {
    loadSuggestMap().then(setSuggestMap);
  }, []);

  const { width, height } = Dimensions.get('window');

  const [widthDevice, setWidthDevice] = useState(width);
  const [heightDevice, setHeightDevice] = useState(height);

  // Đăng ký listener MỘT lần (trước đây gọi ngay trong thân render -> mỗi lần
  // render lại thêm một listener mới, không gỡ -> rò rỉ + re-render dồn).
  useEffect(() => {
    const sub = Dimensions.addEventListener('change', ({ window }) => {
      setWidthDevice(window.width);
      setHeightDevice(window.height);
    });
    return () => sub?.remove();
  }, []);

  function pushToSearch() {
    if (!go) {
      setPositionYArr([]);
      setGo(true);
      if (input) {
        if (input.match(/(\w+|\(|\)|\.|\+|\-|\,|\&|\?|\;|\!|\/)/gim)) {
          let inputSearchLawReg = input;

          inputSearchLawReg = input.replace(/\(/gim, '\\(');

          inputSearchLawReg = inputSearchLawReg.replace(/\)/gim, '\\)');

          inputSearchLawReg = inputSearchLawReg.replace(/\./gim, '\\.');

          inputSearchLawReg = inputSearchLawReg.replace(/\+/gim, '\\+');

          // if(input.match(/\//img)){
          //   inputSearchLawReg = inputSearchLawReg.replace(/\//img,'\\/')
          // }

          inputSearchLawReg = inputSearchLawReg.replace(/\\/gim, '.');

          setValueInput(inputSearchLawReg);
        } else {
          Alert.alert('Thông báo', 'Vui lòng nhập từ khóa hợp lệ');
        }
        // setSearchCount(searchResultCount);

        setCurrentSearchPoint(1);
        Keyboard.dismiss();
      } else {
        Alert.alert('Thông báo', 'Vui lòng nhập từ khóa hợp lệ');
      }
    } else if (go && positionYArr.length) {
      list.current.scrollTo({
        y: positionYArr[0], //- 57
      });
      setCurrentSearchPoint(1);
    }
  }

  const { loading } = useSelector(state => state['read']);
  // console.log('loading',loading);

  // Đang đọc văn bản đã tải về từ máy (file JSON lớn, vd Bộ luật Hình sự):
  // JSON.parse + vẽ hàng nghìn View chặn JS vài giây -> phải hiện overlay
  // loading TRƯỚC rồi mới đọc (redux `loading` chỉ bật khi tải qua mạng).
  const [localLoading, setLocalLoading] = useState(true);
  // nguồn nội dung: null = chưa biết, 'local' = bản đã tải, 'remote' = gọi mạng
  const [contentSource, setContentSource] = useState(null);


  async function callOneLaw() {
    // dùng để khi qua screen related Law khác khi quay về vẫn còn
    let info = await fetch(
      `${API_BASE}/callOneLaw`,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ screen: route.params.screen }),
      },
    );

    let respond = await info.json();
    return respond;
  }

  useEffect(() => {
    // Bản đã tải về: không gọi mạng nữa (trước đây vẫn gọi -> vẽ lại toàn bộ
    // văn bản lớn lần 2 khi mạng trả về).
    if (contentSource !== 'remote') return;
    callOneLaw()
      .then(res => {
        setContent(res.content);
        setInfo(res.info || {});
        setTables(indexTables(res.tables));
      })
      .catch(() => {});
  }, [loading, contentSource]);

  // Tắt overlay khi nội dung bản tải về đã commit (effect chạy SAU lần vẽ nặng).
  useEffect(() => {
    if (localLoading && contentSource === 'local' && Content && Content.length) {
      const t = setTimeout(() => setLocalLoading(false), 0);
      return () => clearTimeout(t);
    }
  }, [Content, contentSource, localLoading]);

  useEffect(() => {
    if (!exists) {
    }
  }, [exists]);

  async function getContentExist() {
    const all = await readUserJson(DOWNLOADED_FILE, null);
    if (all) return { all };
  }

  useEffect(() => {
    let cancelled = false;
    // Chờ chuyển màn xong + 1 khung hình để overlay loading kịp vẽ ra, rồi mới
    // đọc/parse file (nếu đọc ngay, JS bị chặn -> màn hình trắng, không spinner).
    let readTimer;
    const task = InteractionManager.runAfterInteractions(() => {
      readTimer = setTimeout(() => {
        getContentExist()
          .then(cont => {
            if (cancelled) return;
            const law =
              cont && cont.all ? cont.all[route.params.screen] : undefined;
            if (law) {
              const content = law.Content;
              setInfo(law.Info || {});
              // bản tải về bằng app cũ không có Tables -> bảng hiện như text như trước
              setTables(indexTables(law.Tables));
              setContent(content || []);
              setContentSource('local');
              if (!content || !content.length) setLocalLoading(false);
            } else {
              setContentSource('remote');
              setLocalLoading(false);
              setExists(true);
              dispatch({ type: 'read', lawName: route.params.screen });
            }
          })
          .catch(() => {
            if (cancelled) return;
            setContentSource('remote');
            setLocalLoading(false);
            dispatch({ type: 'read', lawName: route.params.screen });
          });
      }, 50);
    });

    Animated.timing(animatedForNavi, {
      toValue: find ? 80 : 0,
      duration: 600,
      useNativeDriver: false,
    }).start();

    if (route.params) {
      if (route.params.input) {
        setTimeout(() => {
          pushToSearch();
          Animated.timing(animatedForNavi, {
            toValue: !find ? 80 : 0,
            duration: 600,
            useNativeDriver: false,
          }).start();
          setFind(true);
        }, 500);
      }
    }

    return () => {
      cancelled = true;
      task.cancel();
      clearTimeout(readTimer);
      eachSectionWithChapter = [];
    };
  }, []);

  function collapse(a) {
    // để collapse chương nếu không có mục 'phần thứ...' hoặc mục' phần thứ...' nếu có
    if (a == undefined) {
    } else if (tittleArray.includes(a)) {
      setTittleArray(tittleArray.filter(a1 => a1 !== a));
    } else {
      setTittleArray([...tittleArray, a]);
    }

    let contain = false;
    if (eachSectionWithChapter[a]) {
      for (let m = 0; m < eachSectionWithChapter[a].length; m++) {
        if (tittleArray2.includes(eachSectionWithChapter[a][m])) {
          contain = true;
        } else {
          contain = false;
          break;
        }
      }

      let tittleArray2Copy = tittleArray2;
      for (let m = 0; m < eachSectionWithChapter[a].length; m++) {
        if (!contain) {
          if (!tittleArray2.includes(eachSectionWithChapter[a][m])) {
            tittleArray2.push(eachSectionWithChapter[a][m]);
          }
        } else {
          tittleArray2Copy = tittleArray2Copy.filter(
            item => item != eachSectionWithChapter[a][m],
          );
          setTittleArray2(tittleArray2Copy);
        }
      }
    }
  }

  function collapse2(a) {
    // để collapse chương nếu có mục 'phần thứ...'
    if (a == undefined) {
    } else if (tittleArray2.includes(a)) {
      setTittleArray2(tittleArray2.filter(a1 => a1 !== a));
    } else {
      setTittleArray2([...tittleArray2, a]);
    }
    // setTittle(null);
  }

  let searchResultCount = 0;
  // let c = 0;
  // textStyle (tuỳ chọn): style chữ riêng, vd ô bảng (components/LawTable)
  function highlight(para, word, article, textStyle) {
    // Chuẩn hóa đầu vào về chuỗi để tránh trả về object cho <Text>
    const raw = para && para[0];
    if (raw === undefined || raw === null) {
      return '';
    }

    let text;
    if (typeof raw === 'string') {
      text = raw;
    } else if (Array.isArray(raw)) {
      text = raw.join(' ');
    } else if (typeof raw === 'object') {
      const firstKey = Object.keys(raw)[0];
      text = typeof firstKey === 'string' ? firstKey : JSON.stringify(raw);
    } else {
      text = String(raw);
    }

    // đôi khi Điều ... không có khoản (nội dung chính trong điều) thì điều này giúp không load ['']
    if (word.match(/(\w+|\(|\)|\.|\+|\-|\,|\&|\?|\;|\!|\/)/gim)) {
      let inputRexgex = text.match(new RegExp(String(word), 'igmu'));
      // let inputRexgex = text.match(new RegExp('hội', 'igmu'));
      if (inputRexgex) {
        searchResultCount += inputRexgex.length;
        let searchedPara = text
          .split(new RegExp(String(word), 'igmu'))
          // .split(new RegExp('hội', 'igmu'))
          .reduce((prev, current, i) => {
            if (!i) {
              return [
                <Text
                  noScale
                  style={{
                    ...(article ? { ...styles.dieu } : {}),
                    fontSize,
                    lineHeight,
                    ...textStyle,
                  }}
                  key={`${i}xa`}
                >
                  {current}
                </Text>,
              ];
            }

            function setPositionYSearch({ y }) {
              positionYArr.push(y + currentYRef.current - heightDevice / 3);

              positionYArr.sort((a, b) => {
                if (a > b) {
                  return 1;
                } else {
                  if (a < b) return -1;
                }
              });

              if (go) {
                setTimeout(() => {
                  list.current.scrollTo({
                    y: positionYArr[0], //- 57
                  });
                }, 500);
              }
            }

            return prev.concat(
              <React.Fragment key={`${i}htth`}>
                <View
                  style={{
                    height: go ? 9 : 1,
                  }}
                >
                  <View
                    key={`${i}img`}
                    style={{
                      height: go ? 9 : 1,
                    }}
                    onLayout={event => {
                      event.target.measure(
                        (x, y, width, height, pageX, pageY) => {
                          if (go) {
                            setPositionYSearch({
                              y: y + pageY,
                            });
                          }
                        },
                      );
                    }}
                  ></View>
                </View>
                <Text
                  noScale
                  style={
                    searchResultCount - inputRexgex.length + i - 1 <
                      currentSearchPoint &&
                    searchResultCount - inputRexgex.length + i >=
                      currentSearchPoint
                      ? {
                          ...(article ? { ...styles.dieu } : {}),
                          ...styles.highlight1,
                          fontSize,
                          lineHeight,
                          ...textStyle,
                        }
                      : {
                          ...(article ? { ...styles.dieu } : {}),
                          ...styles.highlight,
                          fontSize,
                          lineHeight,
                          ...textStyle,
                        }
                  }
                  key={`${i}gmi`}
                >
                  {inputRexgex[i - 1]}
                </Text>
              </React.Fragment>,
              <Text
                noScale
                key={`${i}vvv`}
                style={{
                  ...(article ? { ...styles.dieu } : {}),
                  fontSize,
                  lineHeight,
                  ...textStyle,
                }}
              >
                {current}
              </Text>,
            );
          }, []);
        return (
          // View chặn kế thừa style từ Text cha -> phải tự đặt màu chữ (dark mode)
          <View>
            <Text
              noScale
              style={[
                { textAlign: 'justify', color: colors.text, fontSize, lineHeight },
                textStyle,
              ]}
            >
              {searchedPara}
            </Text>
          </View>
        );
      } else {
        return (
          <Text noScale style={textStyle}>
            {text}
          </Text>
        );
      }
    } else {
      return (
        <Text noScale style={textStyle}>
          {text}
        </Text>
      );
    }
  }

  // console.log(positionYArrArtical);
  function setPositionYArtical({ y, key3 }) {
    const value = y + currentYRef.current - insets.top + 15;

    setPositionYArrArtical(prev => {
      const index = prev.findIndex(obj => Object.keys(obj)[0] === key3);

      // đã tồn tại → cập nhật
      // value là vị trí TUYỆT ĐỐI trong nội dung cuộn (pageY + scroll offset),
      // nên chỉ cập nhật chính item này. KHÔNG được dời các item phía sau theo
      // delta: mỗi item tự đo lại vị trí tuyệt đối của mình khi onLayout chạy.
      // Việc dời theo delta trước đây làm sai vị trí của các item ở phần đang
      // mở khi một phần khác được thu gọn/mở lại.
      if (index !== -1) {
        const newArr = [...prev];
        newArr[index] = { [key3]: value };
        return newArr;
      }

      // chưa tồn tại → thêm mới
      return [...prev, { [key3]: value }];
    });
  }

  // Mở từ link "Điều N" của Chat AI (params.article): chờ các Điều đo xong vị
  // trí (debounce — vị trí còn nhảy khi nội dung đang layout) rồi cuộn tới và
  // tô nền Điều đó một lúc. jumpAt đổi mỗi lần bấm link -> bấm lại vẫn cuộn.
  const [jumpTitle, setJumpTitle] = useState(null);
  const jumpDoneRef = useRef(null);
  const jumpArticle = route.params?.article;
  const jumpAt = route.params?.jumpAt;
  useEffect(() => {
    if (!jumpArticle) return;
    const jumpKey = `${jumpArticle}|${jumpAt || ''}`;
    if (jumpDoneRef.current === jumpKey) return;
    const no = String(jumpArticle).toLowerCase();
    const hit = positionYArrArtical.find(o => articleNo(Object.keys(o)[0]) === no);
    if (!hit) return;
    const [title, y] = Object.entries(hit)[0];
    const t = setTimeout(() => {
      jumpDoneRef.current = jumpKey;
      list.current?.scrollTo({ y: Math.max(0, y - 55) });
      setJumpTitle(title);
    }, 600);
    return () => clearTimeout(t);
  }, [positionYArrArtical, jumpArticle, jumpAt]);

  useEffect(() => {
    if (!jumpTitle) return;
    const t = setTimeout(() => setJumpTitle(null), 2500);
    return () => clearTimeout(t);
  }, [jumpTitle]);

  // Lưu node gốc của từng điều theo tiêu đề để có thể ĐO LẠI vị trí bất cứ lúc
  // nào (onLayout chỉ tự chạy khi layout của điều so với cha nó đổi — mở/thu gọn
  // một phần khác KHÔNG kích hoạt onLayout cho các điều bên dưới).
  const articleNodes = useRef({});

  function measureArticle(node, key3) {
    if (!node || !node.measure) return;
    articleNodes.current[key3] = node;
    node.measure((x, y, width, height, pageX, pageY) => {
      setPositionYArtical({ y: y + pageY, key3 });
    });
  }

  // Đo lại vị trí TẤT CẢ các điều — gọi khi panel mở (lúc này mọi phần đều đã
  // bung ra và layout ổn định) để mọi vị trí đều khớp trạng thái expand hiện tại.
  function remeasureAllArticles() {
    Object.keys(articleNodes.current).forEach(key3 => {
      const node = articleNodes.current[key3];
      if (node && node.measure) {
        node.measure((x, y, width, height, pageX, pageY) => {
          setPositionYArtical({ y: y + pageY, key3 });
        });
      }
    });
  }

  // Khi mở panel (article/bookmark), toàn bộ nội dung được ép bung ra
  // (showArticle || ...). Chờ layout bung xong rồi đo lại toàn bộ vị trí điều.
  useEffect(() => {
    if (showArticle) {
      const t = setTimeout(remeasureAllArticles, 300);
      return () => clearTimeout(t);
    }
  }, [showArticle]);

  TopUnitCount = Content && Object.keys(Content).length;

  function Shrink() {
    for (let b = 0; b <= TopUnitCount - 1; b++) {
      if (tittleArray == []) {
        setTittleArray([b]);
      } else {
        setTittleArray(oldArray => [...oldArray, b]);
      }
    }

    let sumChapter = sumChapterArray.reduce((total, currentValue) => {
      // tổng chapter nếu có phần thứ
      if (currentValue) {
        return total + currentValue;
      }
    });

    for (let b = 0; b <= sumChapter - 1; b++) {
      if (tittleArray2 == []) {
        setTittleArray2([b]);
      } else {
        setTittleArray2(oldArray => [...oldArray, b + 1]);
      }
    }
  }

  useEffect(() => {
    setGo(false);
  }, [input]);

  useEffect(() => {
    // setPositionYArr([]);
  }, [go]);

  useEffect(() => {
    if (!loading && route.params.input) {
      pushToSearch();
    }
  }, [loading]);

  useEffect(() => {
    if (currentSearchPoint != 0 && searchResultCount) {
      list.current.scrollTo({
        y: positionYArr[currentSearchPoint - 1], //- 57
      });
    }
  }, [currentSearchPoint]);

  let transY = animatedForNavi.interpolate({
    inputRange: [-100, 0, 80, 90, 100],
    outputRange: [
      0,
      0,
      // findArea có bottom:-11 -> đẩy lên chừng này để mép dưới nằm sát
      // ĐỈNH thanh chức năng, bám theo chiều cao mới của thanh.
      -(functionTabHeight + 11),
      0,
      0,
    ],
  });

  let transX = animatedForNavi.interpolate({
    inputRange: [-100, 0],
    outputRange: [0, (widthDevice / 100) * 60],
  });

  // Bản tối: nền nội dung vốn đã tối nên phủ đậm hơn để panel nổi lên.
  let Opacity = animatedForNavi.interpolate({
    inputRange: [-100, 0],
    outputRange: [isDark ? 0.88 : 0.7, 0],
  });

  let MagginBottom = animatedForNavi.interpolate({
    inputRange: [-100, 0, 80, 90, 100],
    outputRange: [
      50 + insets.bottom / 2,
      50 + insets.bottom / 2,
      90 + insets.bottom / 2,
      10,
      10,
    ],
  });

  useEffect(() => {
    if (find == true) {
      setTittleArray([]);
      setTittleArray2([]);
      Shrink();
    }
    Keyboard.dismiss();
  }, [find]);

  const showToast = content => {
    Toast.show({
      type: 'copyToast',
      text1: `Đã sao chép`,
      visibilityTime: 1500, // thời gian hiển thị
      autoHide: true,
      topOffset: 50 + insets.top, // tránh colliding với gesture bottom });
    });
  };

  // đưa nội dung điều (chuỗi / số / mảng / object) về chuỗi — ĐỆ QUY để không bao
  // giờ lòi ra "[object Object]" (mảng chứa object -> raw.join sẽ ra [object Object]).
  function toPlainText(raw) {
    if (raw === undefined || raw === null) return '';
    if (typeof raw === 'string') return raw;
    if (typeof raw === 'number' || typeof raw === 'boolean') return String(raw);
    if (Array.isArray(raw)) {
      return raw.map(toPlainText).filter(Boolean).join('\n');
    }
    if (typeof raw === 'object') {
      // object dạng {tiêu đề: nội dung} hoặc {"1.": "...", "2.": "..."}: ghép key + value.
      return Object.entries(raw)
        .map(([k, v]) => {
          const val = toPlainText(v);
          return val ? `${k} ${val}` : String(k);
        })
        .filter(Boolean)
        .join('\n');
    }
    return String(raw);
  }

  // tách nội dung điều thành từng khoản theo dòng bắt đầu bằng "số."
  function splitClauses(text) {
    if (typeof text !== 'string' || !text.trim()) return null;
    const lines = text.split('\n');
    const clauses = [];
    let cur = null;
    for (const line of lines) {
      if (/^\s*\d+\.(\s|$)/.test(line)) {
        if (cur !== null) clauses.push(cur);
        cur = line;
      } else {
        cur = cur === null ? line : cur + '\n' + line;
      }
    }
    if (cur !== null) clauses.push(cur);
    return clauses.length > 1 ? clauses : null; // chỉ tách khi có nhiều hơn 1 khoản
  }

  // tách nội dung điều thành mảng khoản (dùng chung cho hiển thị và copy -> luôn khớp index)
  function getClauses(rawContent) {
    const text = toPlainText(rawContent);
    return splitClauses(text) || [text];
  }

  // đọc số khoản ở đầu chuỗi ("3. ..." -> 3); không đánh số (chapeau) -> -1 (lên đầu)
  function clauseNumber(text) {
    const m = String(text).match(/^\s*(\d+)\./);
    return m ? parseInt(m[1], 10) : -1;
  }

  // áp dụng lựa chọn: copy = tên điều + text các khoản đang chọn
  // sắp xếp theo SỐ KHOẢN in trong văn bản (không theo vị trí mảng)
  function applySelection(dieuId, title, items) {
    const sorted = [...items].sort((a, b) => {
      const na = clauseNumber(a.text);
      const nb = clauseNumber(b.text);
      if (na !== nb) return na - nb;
      return a.idx - b.idx;
    });
    const dId = sorted.length ? dieuId : 'none';
    // cập nhật ref trước (đồng bộ) để lần nhấn kế tiếp đọc đúng
    selectedRef.current = { dieuId: dId, clauses: sorted };
    setSelectedDieuId(dId);
    setSelectedClauses(sorted);
    if (sorted.length) {
      const body = stripTableMarks(sorted.map(c => c.text).join('\n'));
      Clipboard.setString(`${title}\n${body}`);
      showToast();
      Vibration.vibrate(20);
    }
  }

  // TAP / LONG-PRESS: chọn hoặc bỏ chọn khoản này (cộng dồn trong cùng điều)
  function toggleClause(dieuId, title, idx, clauseText) {
    const cur = selectedRef.current;
    // đang chọn ở điều khác -> chỉ bỏ chọn (không chọn khoản vừa nhấn)
    if (cur.clauses.length && dieuId !== cur.dieuId) {
      applySelection(dieuId, title, []);
      return;
    }
    const base = dieuId === cur.dieuId ? cur.clauses : [];
    const exists = base.some(c => c.idx === idx);
    const next = exists
      ? base.filter(c => c.idx !== idx)
      : [...base, { idx, text: clauseText }];
    applySelection(dieuId, title, next);
  }

  // tap vào tiêu đề điều -> bật/tắt chọn cả điều (đang có chọn thì xóa hết -> dùng để reset)
  function selectWholeDieu(dieuId, title, clauses) {
    const cur = selectedRef.current;
    if (dieuId === cur.dieuId && cur.clauses.length) {
      applySelection(dieuId, title, []); // đang chọn -> xóa hết
    } else {
      applySelection(
        dieuId,
        title,
        clauses.map((text, idx) => ({ idx, text })),
      );
    }
  }

  // đang trong chế độ chọn (đã có ít nhất 1 khoản được chọn)
  function hasSelection() {
    return selectedRef.current.clauses.length > 0;
  }

  // PRESS thường: chỉ chọn thêm / bỏ chọn khi ĐÃ vào chế độ chọn (long-press trước)
  function pressClause(dieuId, title, idx, clauseText) {
    if (!hasSelection()) return;
    toggleClause(dieuId, title, idx, clauseText);
  }
  function pressDieu(dieuId, title, clauses) {
    if (!hasSelection()) return;
    selectWholeDieu(dieuId, title, clauses);
  }

  // khoản này có đang được chọn không
  function isClauseSelected(dieuId, idx) {
    return (
      selectedDieuId === dieuId && selectedClauses.some(c => c.idx === idx)
    );
  }

  // điều này có đang được chọn không (có ít nhất 1 khoản được chọn)
  function isDieuSelected(dieuId) {
    return selectedDieuId === dieuId && selectedClauses.length > 0;
  }

  // render nội dung điều: mỗi khoản là 1 vùng nhấn riêng
  // nhấn nhẹ (tap) = chọn/bỏ chọn; giữ (long-press) cũng cho kết quả như vậy
  function renderClauses(clauses, dieuTitle, dieuId) {
    return clauses.map((clause, idx) => {
      const pressProps = {
        onLongPress: () => toggleClause(dieuId, dieuTitle, idx, clause),
        onPress: () => pressClause(dieuId, dieuTitle, idx, clause),
      };
      const selectedStyle = isClauseSelected(dieuId, idx)
        ? styles.copiedBg
        : null;

      if (!hasTableMarks(clause)) {
        return (
          <Pressable key={`kh${idx}`} {...pressProps} style={selectedStyle}>
            {renderClauseText(clause)}
          </Pressable>
        );
      }

      // Khoản có bảng: bảng KHÔNG nằm trong Pressable — Pressable giành cử chỉ
      // chạm với ScrollView ngang của bảng (Android chỉ kéo được 1 lần).
      // Phần chữ của khoản vẫn nhấn/giữ để chọn như cũ.
      return (
        <View key={`kh${idx}`} style={selectedStyle}>
          {splitTableSegments(clause).map((seg, k) =>
            seg.type === 'text' ? (
              seg.text ? (
                <Pressable key={`t${k}`} {...pressProps}>
                  {renderClauseText(seg.text)}
                </Pressable>
              ) : null
            ) : (
              <LawTable
                key={`tb${k}`}
                table={Tables[seg.id]}
                lines={seg.lines}
                fontSize={fontSize}
                // đang tìm kiếm: vẽ hết hàng để đếm/tô sáng đủ kết quả
                showAll={Boolean(valueInput)}
                renderText={(text, style) =>
                  highlight([text], valueInput, false, style)
                }
              />
            ),
          )}
        </View>
      );
    });
  }

  // phần chữ của khoản (có tô sáng từ khóa tìm kiếm)
  function renderClauseText(text) {
    return (
      <Text noScale style={[styles.lines, { fontSize, lineHeight }]}>
        {highlight([text], valueInput, false)}
      </Text>
    );
  }

  // ─── Phụ lục / văn bản kèm theo (utils/lawAppendix.js) ───────────────────────
  // Mục cấp cao có khóa bắt đầu bằng U+2062, nối ở cuối Content.
  //  - Tiêu đề phụ lục LUÔN thu gọn/mở được, dù văn bản chính có Chương/Phần hay
  //    chỉ có Điều (dùng chung tittleArray theo chỉ số i -> khi có nút "thu gọn/mở
  //    tất cả" thì nút đó bao luôn phụ lục).
  //  - Đề mục bên trong phụ lục (Phần/Chương/Mục/Quy trình/Mẫu số) cũng thu gọn
  //    được từng cái (appendixClosed), mặc định mở.
  //  - Không có sao/bookmark; khóa mục lục & chọn-copy có tiền tố tên phụ lục để
  //    không trùng "Điều 1" của văn bản chính.
  // KHÔNG đổi onlyArticle ở đây (nếu không nút thu gọn sẽ hiện ở văn bản chỉ có Điều).
  function renderAppendix(key, i) {
    const rawTitle = Object.keys(key)[0];
    const { badge, name, sub, short } = parseAppendixTitle(rawTitle);
    const open = showArticle || find || !tittleArray.includes(i);
    const header = (
      <View style={styles.appendixHeader}>
        <Text style={styles.appendixBadge}>{badge}</Text>
        {name ? (
          <Text
            noScale
            style={[styles.appendixName, { fontSize: fontSize + 2 }]}
          >
            {name.toUpperCase()}
          </Text>
        ) : null}
        {sub ? <Text style={styles.appendixSub}>{sub}</Text> : null}
      </View>
    );
    return (
      <>
        <TouchableOpacity onPress={() => collapse(i)}>{header}</TouchableOpacity>
        <View style={[styles.appendixBody, !open && styles.content]}>
          {renderAppendixItems(key[rawTitle], i, short, '')}
        </View>
      </>
    );
  }

  function renderAppendixItems(items, i, short, path) {
    if (!Array.isArray(items)) {
      // dữ liệu lạ: hiện như 1 khối chữ
      const clauses = getClauses(items);
      return renderClauses(clauses, short, `p-${i}-${path}x`);
    }
    return items.map((item, j) => {
      if (!item || typeof item !== 'object') return null;
      const title = Object.keys(item)[0];
      const value = item[title];
      const id = `p-${i}-${path}${j}`;

      if (Array.isArray(value)) {
        // Chương / Quy trình / Mẫu số… trong phụ lục: nhấn để thu gọn / mở
        const groupOpen = showArticle || find || !appendixClosed.includes(id);
        return (
          <View key={id}>
            <TouchableOpacity
              onPress={() =>
                setAppendixClosed(old =>
                  old.includes(id) ? old.filter(x => x !== id) : [...old, id],
                )
              }
            >
              <Text noScale style={[styles.appendixChapter, { fontSize }]}>
                {String(title).toUpperCase()}
              </Text>
            </TouchableOpacity>
            <View style={!groupOpen && styles.content}>
              {renderAppendixItems(value, i, short, `${path}${j}-`)}
            </View>
          </View>
        );
      }

      const hasTitle = String(title).trim() !== '';
      const copyTitle = hasTitle ? `${short} - ${title}` : short;
      const clauses = getClauses(value);
      return (
        <Animated.View
          key={id}
          style={{ paddingVertical: 4 }}
          onLayout={
            hasTitle
              ? event => measureArticle(event.target, `${short} · ${title}`)
              : undefined
          }
        >
          {hasTitle && (
            <Pressable
              onLongPress={() => selectWholeDieu(id, copyTitle, clauses)}
              onPress={() => pressDieu(id, copyTitle, clauses)}
            >
              <Text
                noScale
                style={[
                  styles.dieu,
                  { fontSize, lineHeight: dieuLineHeight },
                  isDieuSelected(id) ? styles.copiedBg : null,
                ]}
              >
                {highlight([title], valueInput, true)}
              </Text>
            </Pressable>
          )}
          {renderClauses(clauses, copyTitle, id)}
        </Animated.View>
      );
    });
  }

  const a = (key, i, key1, i1a, t) => {
    onlyArticle = false;
    return Object.keys(key)[0] != '0' ? (
      <View
        style={
          showArticle ||
          find ||
          ((t == undefined
            ? tittleArray.includes(i)
            : tittleArray2.includes(t)) &&
            styles.content)
        }
      >
        {key[key1].map((key2, i2) => {
          const title = Object.keys(key2)[0];
          const clauses = getClauses(Object.values(key2)[0]);
          const dieuId = `a-${i}-${i1a === undefined ? 't' : i1a}-${i2}`;
          return (
            <View key={`${i2}a1`}>
              <Animated.View
                style={{
                  paddingVertical: 4,
                }}
                onLayout={event =>
                  measureArticle(event.target, Object.keys(key2)[0])
                }
              >
                {Object.keys(key2) == ' ' ||
                  renderDieuHeader(dieuId, title, clauses, Object.keys(key2))}

                {renderClauses(clauses, title, dieuId)}
              </Animated.View>
            </View>
          );
        })}
      </View>
    ) : (
      <View key={`${i}a3`}></View>
    );
  };

  const b = (keyA, i, keyB) => {
    // phần nếu có mục 'phần' trong văn bản
    onlyArticle = false;

    return (
      <View
      // key={`${i}b`}
      >
        {keyA[keyB].map((keyC, iC) => {
          // keyC ra object là từng chương hoặc ra điều luôn

          let chapterOrdinal = 0;
          if (Object.keys(keyC)[0].match(/(^Chương.*$|^(V|I|X)*\.)/gim)) {
            //nếu có chương

            sumChapterArray[i + 1] = keyA[keyB].length ? keyA[keyB].length : 0;
            sumChapterPrevious = sumChapterArray
              .slice(0, i + 1)
              .reduce((total, currentValue) => {
                if (currentValue) {
                  return total + currentValue;
                }
              });

            chapterOrdinal = sumChapterPrevious + iC + 1;
            if (!eachSectionWithChapter[i]) {
              eachSectionWithChapter[i] = [chapterOrdinal];
            } else if (!eachSectionWithChapter[i].includes(chapterOrdinal)) {
              eachSectionWithChapter[i].push(chapterOrdinal);
            }
            return (
              <React.Fragment key={`${iC}b1`}>
                <TouchableOpacity // đây là chương
                  onPress={() => {
                    collapse2(chapterOrdinal);
                  }}
                >
                  <Text
                    // selectable={true}
                    style={{
                      fontSize: 14,
                      color: '#FFFFFF',
                      fontWeight: 'bold',
                      padding: 4,
                      textAlign: 'center',
                      backgroundColor: isDark ? '#1E4A66' : '#66CCFF',
                      marginBottom: 1,
                    }}
                  >
                    {Object.keys(keyC)[0].toUpperCase()}
                  </Text>
                </TouchableOpacity>

                {a(keyC, i, Object.keys(keyC)[0], iC, chapterOrdinal)}
              </React.Fragment>
            );
          } else {
            //nếu không có chương
            return (
              <View
                key={`${iC}b2`}
                style={
                  showArticle ||
                  find ||
                  (tittleArray.includes(i) && styles.content) //////////////////////////////////////////////////////////////////
                }
              >
                <View
                  onLayout={event =>
                    measureArticle(event.target, Object.keys(keyC)[0])
                  }
                  // style={go ? {width: '100%'} : {width: '99%'}}
                >
                  {(() => {
                    const bTitle = Object.keys(keyC)[0];
                    const bClauses = getClauses(Object.values(keyC)[0]);
                    const bDieuId = `b-${i}-${iC}`;
                    return (
                      <>
                        {renderDieuHeader(bDieuId, bTitle, bClauses, Object.keys(keyC))}
                        {renderClauses(bClauses, bTitle, bDieuId)}
                      </>
                    );
                  })()}
                </View>
              </View>
            );
          }
        })}
      </View>
    );
  };

  let onlyArticle = true; // dùng để hiển thị collapse và expand

  // Phụ lục: có phụ lục thì luôn hiện nút thu gọn/mở tất cả (kể cả văn bản chỉ có
  // Điều). Id mọi đề mục bên trong phụ lục (cùng cách đặt với renderAppendixItems)
  // để "thu gọn tất cả" gập luôn từng Quy trình / Chương -> mở 1 phụ lục ra thấy
  // ngay danh sách quy trình.
  const hasAppendix =
    Array.isArray(Content) &&
    Content.some(item => item && isAppendixKey(Object.keys(item)[0]));
  function appendixGroupIds() {
    const ids = [];
    const walk = (items, path) => {
      if (!Array.isArray(items)) return;
      items.forEach((item, j) => {
        if (!item || typeof item !== 'object') return;
        const value = item[Object.keys(item)[0]];
        if (Array.isArray(value)) {
          ids.push(`${path}${j}`);
          walk(value, `${path}${j}-`);
        }
      });
    };
    (Content || []).forEach((item, i) => {
      const k = item && Object.keys(item)[0];
      if (isAppendixKey(k)) walk(item[k], `p-${i}-`);
    });
    return ids;
  }
  const c = (key, i, ObjKeys) => {
    // phần nếu chỉ có Điều ...
    // onlyArticle = true;
    const title = Object.keys(key)[0];
    const clauses = getClauses(key[ObjKeys]);
    const dieuId = `c-${i}`;

    return Object.keys(key)[0] != '0' ? (
      <View key={`${i}c`}>
        <View key={`${i}cInner`}>
          <Animated.View
            style={{ paddingVertical: 4 }}
            onLayout={event => measureArticle(event.target, ObjKeys)}
          >
            {renderDieuHeader(dieuId, title, clauses, [ObjKeys])}

            {renderClauses(clauses, title, dieuId)}
          </Animated.View>
        </View>
      </View>
    ) : (
      <View key={`${i}c1`}></View>
    );
  };

  return (
    <View style={{ flex: 1, position: 'relative' }}>
      {(loading || localLoading) && (
        <View
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            top: 0,
            bottom: 0,
            opacity: 0.7,
            backgroundColor: colors.shadow,
            justifyContent: 'center',
            alignItems: 'center',
            zIndex: 10,
            // height:heightDevice
          }}
        >
          <Text
            style={{
              // nền phủ luôn tối -> chữ trắng ở cả hai chế độ
              color: '#FFFFFF',
              marginBottom: 15,
              fontWeight: 'bold',
            }}
          >
            Xin vui lòng đợi trong giây lát ...
          </Text>
          <ActivityIndicator size="large" color="#FFFFFF"></ActivityIndicator>
        </View>
      )}
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        // tắt: thanh tìm kiếm tự nâng theo bàn phím (keyboardInset)
        enabled={false}
      >
        <View
          ref={screenRef}
          collapsable={false}
          onLayout={onScreenLayout}
          style={{ flex: 1, position: 'relative' }}
        >
          <View
            style={{
              top: 0,
              backgroundColor: colors.primary,
              height: insets.top,
              position: 'absolute',
              width: widthDevice,
              zIndex: 101,
            }}
          ></View>
          <View
            style={{
              display: 'flex',
              flexDirection: 'row',
              top: insets.top,
              width: widthDevice,
              backgroundColor: colors.primary,
              position: 'relative',
              height: 50,
              justifyContent: 'space-between',
              alignItems: 'center',
              paddingRight: 17,
              paddingLeft: 17,
              opacity: 1,
              zIndex: 100,
            }}
          >
            <TouchableOpacity
              style={{ width: 74 }} // = cụm nút bên phải, để logo luôn ở giữa
              onPressIn={() => {
                navigation.goBack();
              }}
            >
              <Ionicons
                name="chevron-back-outline"
                style={styles.IconInfo}
              ></Ionicons>
            </TouchableOpacity>
            <TouchableOpacity
              style={{
                backgroundColor: 'yellow',
                height: 40,
                alignItems: 'center',
                justifyContent: 'center',
                overflow: 'hidden',
                borderRadius: 30,
              }}
              onPressIn={() => {
                navigation.popToTop();
                console.log(2);
              }}
            >
              <Image
                style={{
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: 'yellow',
                }}
                source={require('../assets/t.png')}
              ></Image>
            </TouchableOpacity>
            <View
              style={{
                width: 74,
                alignItems: 'center',
                flexDirection: 'row',
                justifyContent: 'flex-end',
              }}
            >
              <TouchableOpacity
                style={{ marginRight: 14 }}
                onPressIn={() => {
                  Keyboard.dismiss();
                  setShowFontPanel(true);
                }}
              >
                <Ionicons name="text-outline" style={{...styles.IconInfo,fontSize: 26}} />
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.iconInfoContainer}
                onPressIn={() => {
                  setModalStatus(true);
                  // ModalVisibleStatus.updateModalStatus(true);
                }}
              >
                <Ionicons
                  name="document-text-outline"
                  style={styles.IconInfo}
                ></Ionicons>
              </TouchableOpacity>
            </View>
          </View>

          {Boolean(Content.length) && (
            <>
              <Animated.View
                style={{ marginBottom: MagginBottom, marginTop: insets.top }}
              >
                <ScrollView
                  onScroll={event => {
                    {
                      const { y } = event.nativeEvent.contentOffset;
                      currentYRef.current = y;
                    }
                  }}
                  ref={list}
                  showsVerticalScrollIndicator={true}
                  //   scrollEventThrottle={100}   // nếu thêm cái này thì từ tìm được lần thứ 2 trở đi sẽ không đúng vị trí nữa
                >
                  <Text key={'abc'} style={styles.titleText}>
                    {Info && Info['lawNameDisplay']}
                  </Text>
                  {Content &&
                    Content.map((key, i) => {
                      if (i + 1 == Content.length) {
                        // dispatch(noLoading())
                      }
                      // console.log('key',key);

                      if (isAppendixKey(Object.keys(key)[0])) {
                        return (
                          <View key={`${i}Main`}>
                            {renderAppendix(key, i)}
                          </View>
                        );
                      }

                      return (
                        <View key={`${i}Main`}>
                          {(Object.keys(key)[0].match(
                            /^(phần\s+(thứ|[ivx]|\d).*)|^chương .*/gim,
                          ) ||
                            Object.keys(key)[0].match(
                              /^(V|I|X|A|B|C|D|E|F|G|H|I|J|K|L|M|N|O|P|Q|R|S|T|U|V|W|X|Y|Z)*\./,
                            )) && (
                            <TouchableOpacity
                              // key={`${i}qq`}
                              style={styles.chapter}
                              onPress={() => {
                                collapse(i);
                                // setTittle(i);
                              }}
                            >
                              <Text
                                // key={`${i}bb`}
                                style={{
                                  fontSize: 18,
                                  color: colors.text,
                                  fontWeight: 'bold',
                                  padding: 9,
                                  textAlign: 'center',
                                }}
                              >
                                {Object.keys(key)[0].toUpperCase()}
                              </Text>
                            </TouchableOpacity>
                          )}
                          {Object.keys(key)[0].match(
                            /^phần\s+(thứ|[ivx]|\d).*/gim,
                          ) || Object.keys(key)[0].match(/^(A|B|C|D|E|F|G|H)\./)
                            ? b(key, i, Object.keys(key)[0])
                            : Object.keys(key)[0].match(
                                /(^chương .*|^(V|I|X)*\.)/gim,
                              )
                            ? a(key, i, Object.keys(key)[0])
                            : c(key, i, Object.keys(key)[0])}
                        </View>
                      );
                    })}
                  <View style={{ height: functionTabHeight }}></View>
                </ScrollView>
              </Animated.View>
            </>
          )}
          <>
            {showArticle && (
              <SidePanel
                inputSearchArtical={inputSearchArtical}
                setInputSearchArtical={setInputSearchArtical}
                mode={panelMode}
                positions={positionYArrArtical}
                transX={transX}
                Opacity={Opacity}
                widthDevice={widthDevice}
                insets={insets}
                bookmarks={bookmarks}
                onToggleBookmark={toggleBookmark}
                onClose={() => {
                  Keyboard.dismiss();
                  hidePanelLater();
                  animateNavi(0);
                }}
                onSelect={y => {
                  Keyboard.dismiss();
                  cancelHidePanel();
                  setShowArticle(false);
                  list.current.scrollTo({ y: y - 55 });
                  animateNavi(0);
                }}
              />
            )}
          </>
          <View
            style={{
              ...styles.functionTab,
              // height - paddingBottom = FUNCTION_TAB_CONTENT_HEIGHT (44dp),
              // vừa đủ cho styles.tab (40dp) -> hàng nút căn giữa thật sự,
              // không còn tràn lên trên như công thức insets cũ.
              paddingBottom: bottomInset,
              height: functionTabHeight,
              bottom: 0,
            }}
          >
            {(!onlyArticle || hasAppendix) && (
              <TouchableOpacity
                style={styles.tab}
                onPress={() => {
                  setFind(false);

                  hidePanelLater();

                  // đang thu gọn TOÀN BỘ -> mở ra; còn lại (đang mở hết hoặc mở
                  // một phần) -> thu gọn toàn bộ.
                  const isFullyCollapsed =
                    TopUnitCount > 0 && tittleArray.length >= TopUnitCount;
                  if (isFullyCollapsed) {
                    setTittleArray([]);
                    setTittleArray2([]);
                    setAppendixClosed([]);
                  } else {
                    setTittleArray([]);
                    Shrink();
                    setAppendixClosed(appendixGroupIds());
                  }

                  animateNavi(0);
                }}
              >
                <Ionicons
                  name={
                    TopUnitCount > 0 && tittleArray.length >= TopUnitCount
                      ? 'chevron-expand-outline'
                      : 'chevron-collapse-outline'
                  }
                  style={styles.innerTab}
                ></Ionicons>
              </TouchableOpacity>
            )}
            <TouchableOpacity
              style={styles.tab}
              onPress={() => {
                if (list.current) {
                  list.current.scrollTo({ y: 0 });
                  hidePanelLater();
                }
              }}
            >
              <Ionicons
                name="arrow-up-outline"
                style={styles.innerTab}
              ></Ionicons>
            </TouchableOpacity>

            <TouchableOpacity
              // style={find ? styles.ActiveTab : styles.tab}
              style={styles.tab}
              onPress={() => {
                setFind(!find);
                hidePanelLater(400);
                animateNavi(!find ? 80 : 0, 400);

                setTittleArray([]);
                setTittleArray2([]);
                // Shrink();
                setGo(false);
              }}
            >
              {/* <Text style={styles.innerTab}>Find</Text> */}
              <Ionicons
                name="search-outline"
                style={find ? styles.ActiveInner : styles.innerTab}
              ></Ionicons>
            </TouchableOpacity>
            <TouchableOpacity
              // style={showArticle && !find ? styles.ActiveTab : styles.tab}
              style={styles.tab}
              onPress={() => {
                if (list.current) {
                  // đang mở đúng chế độ 'article' -> đóng; ngược lại -> mở chế độ article
                  const willClose = showArticle && panelMode === 'article';
                  if (willClose) {
                    hidePanelLater();
                  } else {
                    cancelHidePanel();
                    setPanelMode('article');
                    setShowArticle(true);
                  }
                  setFind(false);
                  Keyboard.dismiss();
                  animateNavi(willClose ? 0 : -100);

                  setTittleArray([]);
                  setTittleArray2([]);
                }
              }}
            >
              <Ionicons
                name="menu-outline"
                style={
                  showArticle && panelMode === 'article'
                    ? styles.ActiveInner
                    : styles.innerTab
                }
              ></Ionicons>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.tab}
              onPress={() => {
                if (list.current) {
                  // đang mở đúng chế độ 'bookmark' -> đóng; ngược lại -> mở chế độ ghi nhớ
                  const willClose = showArticle && panelMode === 'bookmark';
                  if (willClose) {
                    hidePanelLater();
                  } else {
                    cancelHidePanel();
                    setPanelMode('bookmark');
                    setShowArticle(true);
                  }
                  setFind(false);
                  Keyboard.dismiss();
                  animateNavi(willClose ? 0 : -100);

                  setTittleArray([]);
                  setTittleArray2([]);
                }
              }}
            >
              <Ionicons
                name={
                  showArticle && panelMode === 'bookmark'
                    ? 'bookmark'
                    : 'bookmark-outline'
                }
                style={
                  showArticle && panelMode === 'bookmark'
                    ? styles.ActiveInner
                    : styles.innerTab
                }
              ></Ionicons>
            </TouchableOpacity>
          </View>

          <Animated.View
            style={{
              ...styles.findArea,
              width: widthDevice,
              // bàn phím mở: đặt mép dưới ngay đỉnh bàn phím bằng `bottom`,
              // không cộng dồn với transY (Animated JS bị mất khi render lại)
              // chỉ khi đang mở thanh tìm kiếm: ô tìm điều luật ở panel bên
              // cũng bật bàn phím, không được kéo thanh đang ẩn lên theo
              ...(find && keyboardInset
                ? { bottom: keyboardInset }
                : { transform: [{ translateY: transY }] }),
            }}
          >
            <View
              // distance={10}
              // startColor={'gray'}
              // sides={'top'}
              style={{ ...styles.searchView, width: widthDevice }}
            >
              {/* <View style={styles.searchView}> */}

              <View
                style={{
                  flexDirection: 'row',
                  width: 86,
                  justifyContent: 'space-around',
                  height: '100%',
                  alignItems: 'center',
                  alignContent: 'center',
                }}
              >
                <TouchableOpacity
                  style={styles.tabSearch}
                  onPress={() => {
                    currentSearchPoint == 1
                      ? setCurrentSearchPoint(positionYArr.length)
                      : setCurrentSearchPoint(currentSearchPoint - 1);

                    if (currentSearchPoint == searchResultCount) {
                      list.current.scrollTo({
                        y: positionYArr[currentSearchPoint - 1],
                      });
                    }
                  }}
                >
                  <Ionicons
                    name="caret-up-outline"
                    style={{
                      paddingLeft: 12,
                      paddingRight: 12,
                      fontSize: 18,
                      color: colors.textMuted,
                      // textAlign: 'center',
                      // fontWeight: 'bold',
                      // fontSize: 25,
                    }}
                  ></Ionicons>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.tabSearch}
                  onPress={() => {
                    currentSearchPoint == positionYArr.length
                      ? setCurrentSearchPoint(1)
                      : setCurrentSearchPoint(currentSearchPoint + 1);
                    if (currentSearchPoint == searchResultCount) {
                      list.current.scrollTo({
                        y: positionYArr[currentSearchPoint - 1],
                      });
                    }
                  }}
                >
                  <Ionicons
                    name="caret-down-outline"
                    style={{
                      paddingLeft: 12,
                      paddingRight: 12,
                      fontSize: 18,
                      color: colors.textMuted,
                      // textAlign: 'center',
                      // fontWeight: 'bold',
                      // fontSize: 25,
                    }}
                  ></Ionicons>
                </TouchableOpacity>
              </View>

              <View style={styles.inputArea}>
                <View style={{ flexDirection: 'row', width: '89%' }}>
                  <TextInput
                    ref={textInputFind}
                    selectTextOnFocus={true}
                    style={{
                      width: '90%',
                      color: colors.text,
                      height: 35,
                      fontSize: 13,
                      padding: 0,
                      paddingLeft: 10,
                    }}
                    onChangeText={text => setInput(text)}
                    autoFocus={false}
                    value={input}
                    placeholder=" Vui lòng nhập từ khóa ..."
                    placeholderTextColor={colors.placeholder}
                    onSubmitEditing={() => pushToSearch()}
                  ></TextInput>
                  <TouchableOpacity
                    style={{
                      color: colors.onPrimary,
                      fontSize: 16,
                      flex: 1,
                      flexDirection: 'row',
                      justifyContent: 'space-evenly',
                      right: 0,
                      alignItems: 'center',
                    }}
                    onPress={() => {
                      setInput('');
                      textInputFind.current.focus();
                    }}
                  >
                    {input && (
                      <Ionicons
                        name="close-circle-outline"
                        style={{
                          color: colors.text,
                          fontSize: 20,
                          textAlign: 'center',
                          width: '100%',
                          height: 20,
                        }}
                      ></Ionicons>
                    )}
                  </TouchableOpacity>
                </View>
                <View
                  style={{
                    flex: 1,
                    flexDirection: 'column',
                    justifyContent: 'center',
                    alignContent: 'center',
                    padding: 0,
                    left: 0,
                    alignItems: 'center',
                  }}
                >
                  <Text
                    style={{
                      color: colors.text,
                      fontSize: 8,
                      textAlign: 'center',
                      // minWidth:18
                    }}
                  >
                    {searchResultCount
                      ? `${currentSearchPoint}`
                      : searchResultCount}
                  </Text>
                  <Text
                    style={{
                      color: colors.text,
                      fontSize: 8,
                      textAlign: 'center',
                      borderTopColor: colors.textMuted,
                      borderTopWidth: 1,
                      // minWidth:18,
                    }}
                  >
                    {searchResultCount
                      ? `${searchResultCount}`
                      : searchResultCount}
                  </Text>
                </View>
              </View>
              <View
                style={{
                  width: 52,
                  justifyContent: 'center',
                  flexDirection: 'row',
                }}
              >
                <TouchableOpacity
                  style={styles.searchBtb}
                  onPress={() => {
                    pushToSearch();
                  }}
                >
                  <Ionicons
                    name="return-down-forward-outline"
                    style={{
                      color: colors.onPrimary,
                      fontWeight: 'bold',
                      fontSize: 18,
                    }}
                  ></Ionicons>
                </TouchableOpacity>
              </View>
            </View>
          </Animated.View>

          {/* Panel chỉnh cỡ chữ: nền trong suốt để thấy chữ đổi ngay phía sau */}
          <Modal
            transparent
            statusBarTranslucent // toạ độ tính từ mép trên màn hình như header
            animationType="fade"
            visible={showFontPanel}
            onRequestClose={() => setShowFontPanel(false)}
          >
            <Pressable
              style={{ flex: 1 }}
              onPress={() => setShowFontPanel(false)}
            >
              <Pressable
                // chặn tap trong panel lan ra nền (nền sẽ đóng panel)
                onPress={() => {}}
                style={[styles.fontPanel, { top: insets.top + 50 }]}
              >
                <TouchableOpacity
                  style={[
                    styles.fontBtn,
                    fontSize <= FONT_MIN && styles.fontBtnDisabled,
                  ]}
                  disabled={fontSize <= FONT_MIN}
                  onPress={() => changeFontSize(fontSize - 1)}
                >
                  <Text style={[styles.fontBtnText, { fontSize: 14 }]}>A-</Text>
                </TouchableOpacity>
                <Text style={styles.fontValue}>{fontSize}</Text>
                <TouchableOpacity
                  style={[
                    styles.fontBtn,
                    fontSize >= FONT_MAX && styles.fontBtnDisabled,
                  ]}
                  disabled={fontSize >= FONT_MAX}
                  onPress={() => changeFontSize(fontSize + 1)}
                >
                  <Text style={[styles.fontBtnText, { fontSize: 20 }]}>A+</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[
                    styles.fontBtn,
                    { width: 'auto', paddingHorizontal: 10 },
                    customFontSize == null && styles.fontBtnDisabled,
                  ]}
                  // đang theo cỡ chữ toàn app -> không có gì để đặt lại
                  disabled={customFontSize == null}
                  onPress={resetFontSize}
                >
                  <Text style={{ fontSize: 13, color: colors.text }}>Mặc định</Text>
                </TouchableOpacity>
              </Pressable>
            </Pressable>
          </Modal>

          <Modal
            presentationStyle="pageSheet"
            animationType="slide"
            visible={modalStatus}
            onRequestClose={() => setModalStatus(false)}
            style={{}}
          >
            <ScrollView
              style={{
                backgroundColor: isDark ? colors.bg : '#EEEFE4',
                paddingTop: Platform.OS === 'ios' ? 0 : insets.top,
              }}
            >
              <View style={{ paddingBottom: 70 }}>
                <View
                  style={{
                    // marginTop:20,
                    backgroundColor: colors.surface, // #CCCCCC
                    flexDirection: 'row',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    height: 60,
                    borderColor: isDark ? colors.border : '#2F4F4F',
                  }}
                >
                  <TouchableOpacity
                    onPress={() => {
                      setModalStatus(false);
                    }}
                    style={{
                      alignItems: 'center',
                      justifyContent: 'center',
                      height: 60,
                      width: 60,
                      // borderWidth:4,
                      borderColor: colors.borderStrong,
                      // borderRadius:10,
                      // backgroundColor:'white',
                    }}
                  >
                    <Ionicons
                      name="close-outline"
                      style={{
                        color: colors.text,
                        fontSize: 30,
                        textAlign: 'center',
                        // width: '100%',
                        fontWeight: 'bold',
                      }}
                    ></Ionicons>
                  </TouchableOpacity>
                  <View
                    style={{
                      flexDirection: 'row',
                      backgroundColor: colors.surface,
                      alignItems: 'center',
                      flex: 1,
                      justifyContent: 'flex-end',
                    }}
                  >
                    {exists && (
                      <TouchableOpacity
                        onPress={() => {
                          if (!loading) {
                            StoreInternal();
                            setExists(false);
                          }
                        }}
                        style={{
                          alignItems: 'center',
                          width: 70,
                          height: 60,
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        <Ionicons
                          name="save-outline"
                          style={{
                            color: isDark ? colors.primaryText : '#009933',
                            fontSize: 25,
                            textAlign: 'center',
                            width: '100%',
                            fontWeight: 'bold',
                          }}
                        ></Ionicons>
                      </TouchableOpacity>
                    )}
                    {!exists && (
                      <TouchableOpacity
                        onPress={async () => {
                          Alert.alert(
                            'Thông báo',
                            'Bạn có muốn xóa văn bản ra khỏi bộ nhớ không?',
                            [
                              {
                                text: 'Thoát',
                                style: 'cancel',
                              },
                              {
                                text: 'Xoá',
                                onPress: () => {
                                  if (!loading) {
                                    DeleteInternal();
                                    setExists(true);
                                  }
                                },
                              },
                            ],
                          );
                        }}
                        style={{
                          // backgroundColor: '#00CC33',
                          // padding: 20,
                          alignItems: 'center',
                          width: 70,
                          height: 60,
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        <Ionicons
                          name="trash-outline"
                          style={{
                            color: isDark ? colors.danger : 'red',
                            fontSize: 25,
                            textAlign: 'center',
                            fontWeight: 'bold',
                          }}
                        ></Ionicons>
                      </TouchableOpacity>
                    )}
                  </View>
                </View>
                <View
                  style={{
                    padding: 20,
                    paddingTop: 30,
                    paddingBottom: 20,
                    // backgroundColor: 'blue',
                  }}
                >
                  <Text
                    noScale
                    style={{
                      textAlign: 'center',
                      fontSize: Math.round((fontSize * 23) / FONT_DEFAULT),
                      fontWeight: 'bold',
                      color: colors.text,
                    }}
                  >
                    THÔNG TIN CHI TIẾT
                  </Text>
                </View>
                <View
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    paddingTop: 10,
                    justifyContent: 'space-evenly',
                    alignItems: 'center',
                    // backgroundColor: 'green',
                    paddingLeft: '5%',
                    paddingRight: '5%',
                  }}
                >
                  <View
                    style={{ ...styles.ModalInfoContainer, borderTopWidth: 2 }}
                  >
                    <View style={{ width: '40%', justifyContent: 'center' }}>
                      <Text noScale style={modalStyles.ModalInfoTitle}>Tên gọi:</Text>
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text noScale style={{ ...modalStyles.ModalInfoContent }}>
                        {Info && Info['lawNameDisplay']}
                      </Text>
                    </View>
                  </View>
                  <View style={styles.ModalInfoContainer}>
                    <View style={{ width: '40%', justifyContent: 'center' }}>
                      <Text noScale style={modalStyles.ModalInfoTitle}>
                        Trích yếu nội dung:
                      </Text>
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text
                        noScale
                        style={{
                          ...modalStyles.ModalInfoContent,
                          textAlign: 'justify',
                        }}
                      >
                        {Info && Info['lawDescription']}
                      </Text>
                    </View>
                  </View>
                  <View style={styles.ModalInfoContainer}>
                    <View style={{ width: '40%' }}>
                      <Text noScale style={modalStyles.ModalInfoTitle}>Ngày ký:</Text>
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text noScale style={modalStyles.ModalInfoContent}>
                        {formatDateVN(Info?.lawDaySign)}
                      </Text>
                    </View>
                  </View>
                  {Info['lawDayActive'] && (
                    <View style={styles.ModalInfoContainer}>
                      <View style={{ width: '40%' }}>
                        <Text noScale style={modalStyles.ModalInfoTitle}>
                          Ngày có hiệu lực:
                        </Text>
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text noScale style={modalStyles.ModalInfoContent}>
                          {formatDateVN(Info?.lawDayActive)}
                        </Text>
                      </View>
                    </View>
                  )}

                  {Info['lawNumber'] && (
                    <View style={styles.ModalInfoContainer}>
                      <View style={{ width: '40%' }}>
                        <Text noScale style={modalStyles.ModalInfoTitle}>Số văn bản:</Text>
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text noScale style={modalStyles.ModalInfoContent}>
                          {Info && !Info['lawNumber'].match(/^0001\\HP/gim)
                            ? Info['lawNumber']
                            : ''}
                        </Text>
                      </View>
                    </View>
                  )}

                  <View style={styles.ModalInfoContainer}>
                    <View style={{ width: '40%' }}>
                      <Text noScale style={modalStyles.ModalInfoTitle}>Tên người ký:</Text>
                    </View>
                    <View
                      style={{ flex: 1, paddingBottom: 10, paddingTop: 10 }}
                    >
                      {Info && !Array.isArray(Info['nameSign']) ? (
                        <Text noScale style={modalStyles.ModalInfoContent}>
                          {Info['nameSign']}
                        </Text>
                      ) : (
                        Info['nameSign'] &&
                        Info['nameSign'].map((key, i) => (
                          <View key={`${i}nameSign`}>
                            <Text
                              noScale
                              style={{ ...modalStyles.ModalInfoContentLawRelated }}
                            >
                              {`- ${key}`}
                            </Text>
                          </View>
                        ))
                      )}
                    </View>
                  </View>

                  <View style={styles.ModalInfoContainer}>
                    <View style={{ width: '40%' }}>
                      <Text noScale style={modalStyles.ModalInfoTitle}>
                        Chức vụ người ký:
                      </Text>
                    </View>
                    <View
                      style={{ flex: 1, paddingBottom: 10, paddingTop: 10 }}
                    >
                      {Info && !Array.isArray(Info['roleSign']) ? (
                        <Text noScale style={modalStyles.ModalInfoContent}>
                          {Info['roleSign']}
                        </Text>
                      ) : (
                        Info['roleSign'] &&
                        Info['roleSign'].map((key, i) => (
                          <View key={`${i}roleSign`}>
                            <Text
                              noScale
                              style={{ ...modalStyles.ModalInfoContentLawRelated }}
                            >
                              {`- ${key}`}
                            </Text>
                          </View>
                        ))
                      )}
                    </View>
                  </View>
                  <View style={{ ...styles.ModalInfoContainer }}>
                    <View style={{ width: '40%' }}>
                      <Text noScale style={{ ...modalStyles.ModalInfoTitle }}>
                        Cơ quan ban hành:
                      </Text>
                    </View>
                    <View
                      style={{ flex: 1, paddingBottom: 10, paddingTop: 10 }}
                    >
                      {Info && !Array.isArray(Info['unitPublish']) ? (
                        <Text noScale style={modalStyles.ModalInfoContent}>
                          {Info['unitPublish']}
                        </Text>
                      ) : (
                        Info['unitPublish'] &&
                        Info['unitPublish'].map((key, i) => (
                          <View key={`${i}unitPublish`}>
                            <Text
                              noScale
                              style={{ ...modalStyles.ModalInfoContentLawRelated }}
                            >
                              {`- ${key}`}
                            </Text>
                          </View>
                        ))
                      )}
                    </View>
                  </View>
                  {Info && Object.keys(Info).includes('lawRelated') && (
                    <View
                      style={{
                        ...styles.ModalInfoContainer,
                        borderBottomWidth: 2,
                        flexDirection: 'column',
                        //  width: '100%'
                      }}
                    >
                      <View style={{ width: '100%' }}>
                        <Text
                          noScale
                          style={{
                            ...modalStyles.ModalInfoTitle,
                            textAlign: 'center',
                            paddingBottom: 0,
                          }}
                        >
                          Văn bản liên quan:
                        </Text>
                      </View>
                      <View
                        style={{
                          paddingBottom: 10,
                          paddingTop: 10,
                          flexDirection: 'column',
                          width: '100%',
                          paddingRight: 10,
                          paddingLeft: 10,
                        }}
                      >
                        {Info &&
                          // Version mới: lawRelated là MẢNG lawId ["100/2015/QH13", ...].
                          // Version cũ: lawRelated là object { lawId: tên }. Xử lý cả hai
                          // để tránh xung đột với dữ liệu đã lưu / server cũ.
                          (Array.isArray(Info['lawRelated'])
                            ? Info['lawRelated']
                            : Object.keys(Info['lawRelated'])
                          ).map((key, i) => {
                            // "live search exist": tra tên từ suggestMap (local). Với
                            // version mới chỉ hiện khi tồn tại trong suggestMap; version
                            // cũ vẫn fallback về tên đã lưu trong object lawRelated.
                            const savedName = Array.isArray(Info['lawRelated'])
                              ? undefined
                              : Info['lawRelated'][key];
                            let nameLaw = suggestMap[key] || savedName;
                            if (nameLaw) {
                              return (
                                <TouchableOpacity
                                  // style={{backgroundColor:'red'}}
                                  key={`${i}lawRelated`}
                                  onPress={() => {
                                    if (internetConnected) {
                                      navigation.push(`accessLaw`, {
                                        screen: key,
                                      });
                                      setModalStatus(false);
                                    }
                                  }}
                                >
                                  <Text
                                    noScale
                                    style={{
                                      ...modalStyles.ModalInfoContentLawRelated,
                                      textAlign: 'justify',
                                      fontWeight: 600,
                                      fontStyle: 'italic',
                                      // backgroundColor:'blue',
                                      lineHeight: dieuLineHeight,
                                      paddingLeft: 0,
                                    }}
                                  >
                                    - {nameLaw}
                                  </Text>
                                </TouchableOpacity>
                              );
                            }
                          })}
                      </View>
                    </View>
                  )}
                  <TouchableOpacity
                    onPress={async () => {
                      setModalStatus(false);
                    }}
                    style={{
                      padding: 5,
                      marginTop: 30,
                      backgroundColor: colors.card, //#778899
                      // backgroundColor: '#00CC33',
                      alignItems: 'center',
                      width: 100,
                      height: 35,
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'center',
                      borderRadius: 10,
                      // borderColor:'#555555',
                      // borderWidth:1,

                      shadowColor: isDark ? colors.shadow : 'gray',
                      shadowOpacity: 1,
                      shadowOffset: {
                        width: 1,
                        height: 1,
                      },
                      shadowRadius: 4,
                      elevation: 2,
                    }}
                  >
                    <Text
                      style={{
                        // backgroundColor: 'red',
                        // paddingLeft: 10,
                        // paddingRight: 5,
                        fontSize: 15,
                        color: colors.text,
                        fontWeight: 'bold',
                      }}
                    >
                      Đóng
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            </ScrollView>
          </Modal>
        </View>
      </KeyboardAvoidingView>
    </View>
  );
}

// Màu theo theme; bản sáng giữ nguyên màu cũ (các giá trị isDark ? a : b).
const makeStyles = (c, isDark) => ({
  titleText: {
    fontSize: 28,
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: 10,
    paddingBottom: 5,
    textAlign: 'center',
    paddingLeft: 10,
    paddingRight: 10,
    color: isDark ? c.textSecondary : 'rgb(68,68,68)',
    // backgroundColor:'rgb(230,230,230)',
    fontWeight: 'bold',
  },
  chapter: {
    // height: 60,
    justifyContent: 'center',
    backgroundColor: isDark ? '#4A3A12' : '#F9CC76',
    color: c.text,
    alignItems: 'center',
    marginBottom: 1,
  },
  // phụ lục / văn bản kèm theo: tông xanh ngọc để khác hẳn Chương (vàng cam)
  appendixHeader: {
    backgroundColor: isDark ? '#1B6F67' : '#26A69A',
    alignItems: 'center',
    paddingVertical: 8,
    paddingHorizontal: 10,
    // sát phần trên như các Chương (chapter không có marginTop)
    marginBottom: 1,
  },
  appendixBadge: {
    fontSize: 12,
    fontWeight: 'bold',
    color: isDark ? '#1B6F67' : '#26A69A',
    backgroundColor: '#FFFFFF',
    borderRadius: 4,
    paddingHorizontal: 8,
    paddingVertical: 2,
    overflow: 'hidden',
    letterSpacing: 1,
  },
  appendixName: {
    color: '#FFFFFF',
    fontWeight: 'bold',
    textAlign: 'center',
    marginTop: 4,
  },
  appendixSub: {
    color: '#E0F2F1',
    fontStyle: 'italic',
    fontSize: 12,
    textAlign: 'center',
    marginTop: 2,
  },
  appendixBody: {
    borderLeftWidth: 3,
    borderLeftColor: isDark ? '#1B6F67' : '#26A69A',
  },
  appendixChapter: {
    fontWeight: 'bold',
    textAlign: 'center',
    color: isDark ? '#80CBC4' : '#00695C',
    backgroundColor: isDark ? '#12302D' : '#E0F2F1',
    paddingVertical: 6,
    paddingHorizontal: 10,
    // các Quy trình / Chương trong phụ lục nằm sát nhau (thu gọn không bị hở)
    marginBottom: 1,
  },
  dieu: {
    fontWeight: 'bold',
    textAlign: 'justify',
    marginTop: 10,
    paddingLeft: 10,
    paddingRight: 10,
    lineHeight: 22,
    // backgroundColor:'blue',
    alignItems: 'center',
    justifyContent: 'center',
    color: c.text,
  },
  lines: {
    textAlign: 'justify',
    paddingLeft: 10,
    paddingRight: 10,
    paddingBottom: 0,
    fontSize: 14,
    color: c.text,
    lineHeight: 23,
  },
  highlight: {
    color: c.highlightText,
    backgroundColor: c.highlightBg,
    lineHeight: 23,
  },
  highlight1: {
    color: c.highlightText,
    backgroundColor: isDark ? '#B35A00' : 'orange',
    lineHeight: 23,
  },
  // Thu gọn: display:"none" ẩn HẲN khỏi layout. Trước dùng { height: 0 } nhưng RN
  // không clip nội dung con nếu thiếu overflow:"hidden" -> bấm collapse như vô tác dụng.
  content: {
    display: 'none',
  },
  jumpBg: {
    backgroundColor: isDark ? '#4A3F14' : '#FFE9A8',
  },
  copiedBg: {
    backgroundColor: isDark ? '#3A4220' : '#d1daa8ff',
  },
  functionTab: {
    position: 'absolute',
    left: 0,
    right: 0,
    display: 'flex',
    flexDirection: 'row',
    justifyContent: 'space-around',
    bottom: 0,
    backgroundColor: c.tabBar, // #00CD66
    paddingTop: 0,
    zIndex: 10,
    borderTopWidth: 2,
    borderTopColor: c.tabBorder,
    alignItems: 'center',
  },
  tab: {
    // backgroundColor: 'red',
    borderRadius: 30,
    width: '15%',
    height: 40,
    textAlign: 'center',
    justifyContent: 'center',
    display: 'flex',
    alignItems: 'center',
  },
  innerTab: {
    color: c.text,
    textAlign: 'center',
    fontWeight: 'bold',
    fontSize: 18,
  },
  ActiveInner: {
    color: isDark ? c.primaryText : '#00CD66',
    textAlign: 'center',
    fontWeight: 'bold',
    fontSize: 18,
  },
  findArea: {
    display: 'flex',
    flexDirection: 'column',
    bottom: -11,
    position: 'absolute',
    right: 0,
    left: 0,
    borderTopWidth: isDark ? 0 : 0.4,
    borderTopColor: 'gray',
  },
  searchView: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    // bản tối: đảo trắng/đen so với bản sáng
    backgroundColor: isDark ? '#FFFFFF' : '#000000', //#FAEBD7
    overflow: 'hidden',
    margin: 0,
    paddingTop: 1.5,
    paddingBottom: 1.5,
  },
  tabSearch: {
    display: 'flex',
    // width: 55,
    height: '100%',
    // borderRadius: 30,
    // backgroundColor: '#777777',
    justifyContent: 'center',
    alignItems: 'center',
  },
  inputArea: {
    // chiếm hết phần còn lại giữa cụm mũi tên (86) và nút tìm (52)
    flex: 1,
    backgroundColor: isDark ? '#0A0A0A' : '#F5F5F5',
    color: c.text,
    padding: 0,
    alignItems: 'center',
    // paddingLeft: 5,
    // paddingRight: 5,
    fontSize: 15,
    flexDirection: 'row',
    justifyContent: 'space-between',
    borderRadius: 10,
    // borderWidth:1
  },
  searchBtb: {
    backgroundColor: '#008080',
    color: c.onPrimary,
    borderRadius: 30,
    width: 34,
    height: 34,
    display: 'flex',
    alignItems: 'center',
    textAlign: 'center',
    justifyContent: 'center',
    marginLeft: 20,
    marginRight: 20,
    borderWidth: 2,
    borderColor: isDark ? c.border : '#FFFFFF',
  },
  listArticle: {
    position: 'absolute',
    width: '55%',
    top: 0,
    bottom: 0,
    backgroundColor: isDark ? c.card : c.surface,
    display: 'flex',
    right: 0,
    zindex: 9,
    ...(isDark && {
      borderLeftWidth: 1,
      borderLeftColor: c.borderStrong,
      elevation: 12,
      shadowColor: c.shadow,
      shadowOpacity: 0.6,
      shadowRadius: 12,
      shadowOffset: { width: -4, height: 0 },
    }),
  },
  listItem: {
    display: 'flex',
    paddingBottom: 8,
    paddingTop: 10,

    borderBottomWidth: 1,
    borderBottomColor: isDark ? c.border : 'rgb(245,245,247)',
  },
  listItemText: {
    color: c.text,
    textAlign: 'justify',
    marginRight: 5,
    marginLeft: 5,
  },
  ModalInfoContainer: {
    display: 'flex',
    flexDirection: 'row',
    paddingLeft: '2%',
    paddingRight: '2%',
    flexWrap: 'wrap',
    borderWidth: 2,
    borderColor: c.borderStrong,
    // paddingTop: 10,
    // borderBottomWidth: 1,
    borderTopWidth: 2,
    borderBottomWidth: 0,
    marginLeft: 5,
    justifyContent: 'center',
    alignItems: 'center',
    width: '95%',
    // paddingBottom:10
  },
  ModalInfoTitle: {
    paddingBottom: 10,
    paddingTop: 10,
    // flex: 1,
    fontWeight: 'bold',
    fontSize: 15,
    color: c.text,
    paddingRight: 5,
    top: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
  ModalInfoContent: {
    paddingBottom: 10,
    paddingTop: 10,
    flex: 1,
    color: c.text,
    fontSize: 14,
    paddingLeft: '4%',
    // backgroundColor:'yellow',
    textAlignVertical: 'center',
  },
  ModalInfoContentLawRelated: {
    paddingBottom: 5,
    paddingTop: 5,
    flex: 1,
    color: c.text,
    fontSize: 14,
    paddingLeft: '4%',
  },
  IconInfo: {
    fontSize: 30,
    display: 'flex',
    color: c.onPrimary,
  },
  fontPanel: {
    position: 'absolute',
    right: 10,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: c.card,
    borderRadius: 12,
    padding: 8,
    elevation: 6,
    shadowColor: c.shadow,
    shadowOpacity: 0.25,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
  },
  fontBtn: {
    width: 44,
    height: 40,
    borderRadius: 8,
    backgroundColor: isDark ? c.cardAlt : '#EEEEEE',
    alignItems: 'center',
    justifyContent: 'center',
    marginHorizontal: 4,
  },
  fontBtnDisabled: {
    opacity: 0.35,
  },
  fontBtnText: {
    fontWeight: 'bold',
    color: c.text,
  },
  fontValue: {
    minWidth: 32,
    textAlign: 'center',
    fontSize: 16,
    fontWeight: 'bold',
    color: c.text,
  },
});
