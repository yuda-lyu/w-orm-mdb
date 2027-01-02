import path from 'path'
import fs from 'fs'
import jetOpen, { CODE_DUP_KEY, ERRS_JET } from './jet.mjs'
import runLocked, { genLockWait, isBatchFailed } from './runLocked.mjs'
import ensureBins from './ensureBins.mjs'
import cloneDeep from 'lodash-es/cloneDeep.js'
import get from 'lodash-es/get.js'
import map from 'lodash-es/map.js'
import each from 'lodash-es/each.js'
import size from 'lodash-es/size.js'
import split from 'lodash-es/split.js'
import keys from 'lodash-es/keys.js'
import isEqual from 'lodash-es/isEqual.js'
import chunk from 'lodash-es/chunk.js'
import evem from 'wsemi/src/evem.mjs'
import evEmit from 'wsemi/src/evEmit.mjs'
import genIDSeq from 'wsemi/src/genIDSeq.mjs'
import isarr from 'wsemi/src/isarr.mjs'
import iseobj from 'wsemi/src/iseobj.mjs'
import isbol from 'wsemi/src/isbol.mjs'
import isnum from 'wsemi/src/isnum.mjs'
import iseint from 'wsemi/src/iseint.mjs'
import isstr from 'wsemi/src/isstr.mjs'
import isestr from 'wsemi/src/isestr.mjs'
import arrHas from 'wsemi/src/arrHas.mjs'
import pmQueue from 'wsemi/src/pmQueue.mjs'
import cvOrmFind from 'wsemi/src/cvOrmFind.mjs'
import chkOrmStr from 'wsemi/src/chkOrmStr.mjs'
import chkOrmData from 'wsemi/src/chkOrmData.mjs'
import chkReadable from 'wsemi/src/chkReadable.mjs'
import getDiag from 'wsemi/src/getDiag.mjs'
import getDiagSecrets from 'wsemi/src/getDiagSecrets.mjs'
import maskDiagUrl from 'wsemi/src/maskDiagUrl.mjs'
import getErrorMessage from 'wsemi/src/getErrorMessage.mjs'
import fsGetEntryKind from 'wsemi/src/fsGetEntryKind.mjs'
import chkFsResult from 'wsemi/src/chkFsResult.mjs'
import _genModelsByTabs from 'w-orm-reladb/src/genModelsByTabs.mjs'
import { ownErr, markOwnErr, isOwnErr } from 'w-orm-reladb/src/ownErr.mjs'
import { chkOpt, getLoc } from 'w-orm-reladb/src/chkStoreOpt.mjs'
import chkFileName from 'w-orm-reladb/src/chkFileName.mjs'
import {
    getSelectAll,
    getSelectByPk,
    getSelectByPks,
    getEquals,
    getIsBin,
    isBinRow,
    getInsert,
    getSets,
    getUpdate,
    getDeleteByPk,
    getDeleteAll
} from './getCmd.mjs'
import { initSequelize, queryMemory, chkFindColKind, ERR_NOT_ARR } from './queryMemory.mjs'
import { YEAR_MIN, YEAR_MAX, normDates } from './dateRange.mjs'
import { getDeclBins, cvRowBytes, cvReadBins } from './bytes.mjs'
import { isTextCol } from './valForm.mjs'
import hasRows, { isRow } from './hasRows.mjs'
import copyRows, { chkRows } from './copyRows.mjs'
import getSqlStmt from './getSqlStmt.mjs'
import maskDialect from './maskDialect.mjs'
import { TPS_STR, isPkCol, getPkType, chkPkWf, normPk, kFast, kLoose, castPkFind, fillPkSlots, genInnerKeys } from './pk.mjs'


//放置於全域宣告, 若使用useStable=true才可於當創建多實例時仍能全域控管
let pmq = pmQueue(1)


//insert撞鍵核對時單一IN查詢所能容納之主鍵數量上限, 避免IN清單過長超出Jet之查詢文字長度限制
const nPkPerIn = 200


//insert多筆寫入(單一交易)撞鍵而回滾後之再試設定(R-INS-01): 連續nTryInsert次嘗試皆未能排除任何一筆即放棄; 他方鎖定之等候不計入(見runLocked.mjs)
const nTryInsert = 5


//insert多筆寫入撞鍵後, 自撞鍵者起一次以=語句核對之主鍵數量初值(約2ms/個), 有命中即倍增, 令已存在而快速鍵辨識不出之變體很多時, 嘗試次數不隨筆數成長
const nPkPerExact = 50


//同批內之主鍵變體核對時, 每一主鍵至多與同寬鬆鍵之前nPkPerEqual個比較, 令單一語句不超出Jet之長度與欄數限制; 比較不到者由撞鍵後逐筆排除
const nPkPerEqual = 40


//條件(find)之$in/$nin長度上限(單一陣列), 亦為整個find內相異主鍵值之總數上限: 主鍵值需由Jet逐筆以=判定(約1.6ms/個), 2000筆約3.6秒(見sgud/rule/rulebook_find.md之R-WL-00)
const MAX_IN = 2000


//KS_OPT, 各函數所讀之option成員, 依其讀取之次序(見snapOpt)
const KS_OPT = {
    select: ['instance'],
    selectByPk: ['instance'],
    insert: ['returnList', 'instance'],
    insertBulk: ['instance'],
    save: ['instance', 'autoInsert'],
    del: ['instance'],
    delAll: ['instance'],
}


//條件(find)之$and/$or長度上限: SQLite運算式樹深度上限為1000, 平鋪1000項即DB錯誤
const MAX_LIST = 999


//診斷輸出(R-DIAG, 主控dspec〈診斷輸出與遮罩〉; 實作為wsemi之getDiag, 規則見wsemi之R-DIAG-01): safe摘要會用到之鍵(白名單外之鍵由getDiag丟棄, errType與errCode恆含);
//stmt為sql紀錄之敘述種類, mode為操作別, name與type為w-orm-reladb之genModelsByTabs所用(其第4參數diag之契約)
const SAFE_KEYS = ['stmt', 'mode', 'name', 'type']


//連線字串之回顯可保留之scheme(maskDiagUrl): 本套件只接受mdb, 其餘一律***
const SCHEMES = ['mdb']


//noPath, 不套以點結尾之規則者(opt.url、opt.db、opt.cl)之檢核函數, 供w-orm-reladb之getLoc使用(R-STOREOPT); opt.cl可否作為model檔名另由R-MODELNAME檢核
let noPath = () => null


/**
 * 操作Access mdb資料庫
 *
 * 註: 主鍵欄位取自opt.pk，預設為id，支援由呼叫端指定
 * 註: 本套件經connMDB.exe操作Windows內建之Jet 4.0引擎，僅支援.mdb(Jet4)不支援.accdb
 * 註: 主鍵之[命中]一律以Jet引擎之判定為準: Jet之字串等值不分大小寫(含非ASCII)、忽略尾端半形空白、
 * 忽略全半形寬度與平片假名、ß視同ss(已實測); selectByPk、insertBulk、save、del之判定皆交Jet以=語句為之,
 * insert之撞鍵核對以快速鍵對應, 對不上者亦以=語句交Jet判定; 主鍵之定位不依賴IN之結果(Jet對長字串之IN與=不等價)
 * 註: 主鍵值送出前依主鍵欄型別正規化(見pk.mjs之normPk): 字串類主鍵欄之有限數字以String(v)處置(與w-serv-orm一致),
 * 數值類主鍵欄之標準數字字串轉為數字; 型別不符者selectByPk回null、insert/insertBulk/save於寫入前reject、del該筆ok為0;
 * 只收原始值: String與Number包裝物件為無效主鍵(第557項, 原為拆包後同原始值處置)
 * 註: 字串類主鍵超過255字元、含NUL或非良構UTF-16者不可能存在於資料表, 讀取類視為未命中且不送Jet
 * (Jet對超過255字元之字面值於SELECT/DELETE會截斷後比對, 送出將命中或刪除另一列)
 * 註: select與delAll之條件(find)僅支援系列白名單(欄位等值、$eq $ne $gt $gte $lt $lte $in $nin、文件層$and $or; 詳見select與delAll之說明), 白名單外一律整批reject;
 * 主鍵等值類條件($eq、$ne、$in、$nin及隱含等值)改寫為由Jet判定之命中列, 不以JS仿製之等值鍵判定;
 * 主鍵之範圍運算子與非主鍵欄之條件依記憶體sqlite(字串欄為NOCASE); $ne、$nin含無效主鍵值reject; select回傳Jet原列, 內容與selectByPk相同
 * 註: 主鍵欄須為文字或數值型, Jet之GUID型別與DATETIME型別之主鍵欄不支援
 * 註: model有欄名與opt.pk只差大小寫者, 各函數皆整批reject(Jet之欄名不分大小寫, 該欄即主鍵欄, 視為另一欄寫入會改寫主鍵), 訊息為invalid model [資料表名稱]: a column name differs from pk column [主鍵欄名] only in letter case
 * 註: insert與save之原子性倚賴資料表主鍵欄位具唯一約束(PRIMARY KEY)，資料表建立時須含之
 * 註: Jet DATETIME以本地時間分量存放，可存放範圍為本地年100–9999；寫入(insert、insertBulk、save)之Date(任何欄位，含Invalid Date)
 * 本地年小於100或大於9999、或DATE/DATEONLY欄之字串含零填充之小年份(獨立數字串達3位以上而值小於100，如0050-06-15、06/15/0050、June 15, 0050、050-06-15)者，
 * 整批reject且資料庫不變(發出一次error事件，不發change事件；save亦然，含autoInsert為false與不會寫入之列，不降為逐筆ok為0)，
 * 訊息為invalid data: date is not a valid time in years 100-9999 at [data[索引].欄位名]，不回顯值(曆法不存在者如2026-02-30T00:00:00亦同訊息)。
 * 原因: Jet對年0–99依兩位數年規則靜默改年(0050→1950)而不報錯。既有被改年之資料不遷移。兩位數年(如6/15/50)為Jet文件化之寫法，不在此限
 * 註: DATE/DATEONLY欄收到select回傳形式之無時區字串(yyyy-MM-ddTHH:mm:ss或空格分隔，可含小數秒)時驗曆法後正規化為牆上時間yyyy-MM-dd HH:mm:ss再寫入(小數秒捨去，Jet無法經文字寫入；不經Date，故夏令跳過之時刻往返不變)，
 * 令select取出之列可原樣save/insert；含Z或偏移之ISO 8601字串轉為Date(瞬間無歧義)後依本地分量寫入；純日期yyyy-MM-dd驗曆法後原樣交Jet；
 * 字串包裝物件、陣列等非Date物件以String(v)取字串(同寫出時之序列化)判定；其餘字串、數值、布林交Jet判定(現況行為不變)；change事件之data帶正規化值
 * 註: 字串之預檢依model欄型(DATE/DATEONLY)判定，model須把Jet之DATETIME欄宣告為DATE或DATEONLY(宣告為TIME或STRING者字串不預檢)；
 * 資料列之Function或Error列、覆寫valueOf/constructor/Symbol.toStringTag之Date子類別不在保證範圍(已知限制LD5、LD6)
 * 註: DATE欄之日期條件以牆上時間(浮動時間)比較，與主機時區無關，負偏移時區主機含9999年末日哨兵列時亦正確(原已知限制LF8，第87項B4已解；見select之使用須知6.)
 * 註: 字串良構檢核(第66項，見sgud/rule/rulebook_data.md之R-WF)：本套件與Jet之間經UTF-8交換資料，孤立代理碼元(String.prototype.isWellFormed()為false)會被改寫為U+FFFD，
 * 使不同主鍵寫成同一鍵、寫入值與讀回值不同，故一律拒收。(1)主鍵(字串)不得含NUL或孤立代理；(2)寫入資料(insert、insertBulk、save)之鍵名與字串值
 * (含巢狀物件、陣列元素、Map與Set等；model外之鍵亦檢)不得含孤立代理，值之NUL不拒；(3)opt.db、opt.cl、opt.url、opt.storage、opt.fdModels、opt.pk不得含孤立代理，建構時throw invalid opt.名稱: string contains lone surrogate。
 * 處置與無效主鍵同形：insert與insertBulk於寫入前整批reject(先發一次error事件，不發change，不寫任何一筆，以索引最小者為準)；
 * save與del該筆ok為0並附err，同批其餘筆照常(del原為靜默回ok為1，save的autoInsert為false時原亦靜默)；selectByPk回null；select與delAll之find依既有invalid find。
 * 訊息為固定詞彙且不回顯值：invalid id: string contains lone surrogate at [data[索引].主鍵欄]、invalid data: string contains lone surrogate at [路徑]（主鍵含NUL時原因為string contains NUL）。
 * 檢核先於初始化(匯入model)與任何讀取、寫入、刪除，作用於呼叫當下之複本且只使用該複本(insert、insertBulk、save、del於呼叫時複製數據並把非純物件之列攤平為只含自有可列舉屬性之純物件，
 * 繼承之欄位、類別之getter與自帶之toJSON不取，各函數所存之內容因此相同；建構時opt亦只讀一次並複製，不再寫回預設值)，不隨opt.autoGenPk改變；
 * 另於字串進入SQL文字之出口(escVal、escId)再檢一次作最後防線；String包裝物件以其字串值檢核並寫成一般字串(Jet只存文字)，列內Map之物件鍵與帶自訂型別標籤(Symbol.toStringTag)之巢狀物件為共用參照(已知限制)。
 * 既有資料不遷移：修正前經本套件寫入之孤立代理已被改寫為U+FFFD且無從還原，檢出法見README。
 * 註: 主鍵「給了而非字串」即拒絕(第557項，見sgud/rule/rulebook_pk.md之R-PKGIVEN，w-orm系列規則一)：未帶主鍵只有undefined、null、空字串三種(含鍵不存在)，依opt.autoGenPk自動產生或拒絕；
 * 給了而非有效主鍵(布林、物件、陣列、Date、BigInt、Symbol、NaN、±Infinity、String與Number包裝物件等，判斷只收原始值)一律拒絕，不得靜默換成自動產生之主鍵寫入，不隨autoGenPk改變，
 * 訊息為固定詞彙invalid id: not a string or finite number at [data[索引].主鍵欄](不回顯值；有限數字為有效，故訊息同為接受有限數字之型別化後端w-orm-reladb之詞彙)：insert與insertBulk於初始化之前整批reject(發出一次error事件，不發change事件，資料庫不變)，
 * save該筆ok為0並附同訊息之err(逐筆通道，同批其餘筆照常)，del該筆ok為0(既有處置，訊息維持invalid data[索引].主鍵欄)，selectByPk回null，select與delAll之條件不命中任何列。
 * 與其他w-orm套件之有意差異：有限數字(含0)為有效主鍵——字串類主鍵欄存為String(v)，數值類主鍵欄存為數字(見R-PK-02)，因本套件之model可宣告數值類主鍵欄；其餘只收原始值之處置同系列
 * 註: 主鍵只認自有可列舉之資料屬性(第569項，見sgud/rule/rulebook_pk.md之R-PKOWN-01，w-orm系列規則一之補強)：列之主鍵欄(opt.pk)為繼承(原型鏈上，不論值之型別，含有限數字與類別getter、
 * frozen原型、Object.prototype上被定義者)或自有不可列舉者，視為未帶——autoGenPk為true補新主鍵(自有可列舉資料屬性)、為false照未帶之既有處置(整批reject invalid data[索引].主鍵欄, autoGenPk is false)；
 * del該筆ok為0(既有之invalid data[索引].主鍵欄)，不刪除庫內同值之列；save不以繼承值更新或覆寫同值之列；insert與insertBulk不因繼承值而跳過、撞鍵或寫入缺主鍵之列。
 * 非主鍵欄亦只取自有可列舉之屬性(見字串良構檢核之說明)；
 * selectByPk收純量，不適用(傳列物件回null)
 * 註: 讀取即拋錯之輸入(第557項，見sgud/rule/rulebook_readable.md之R-READABLE，w-orm系列規則二，wsemi之chkReadable)：呼叫端給的資料容器(data)、選項(建構opt與各方法之option)、selectByPk之pk，
 * 其判斷(hasRows、isestr、isbol、normPk)判為無效之分支內以chkReadable分辨「不可讀」(已撤銷之Proxy、Symbol.toStringTag拋錯者、ownKeys陷阱拋錯者、get陷阱拋錯者)與「可讀而型別不符」：
 * 不可讀者走原失敗通道並以固定詞彙invalid 名稱: must be a readable value拒絕(名稱為data、option、option.成員名、pk，建構為opt與opt.成員名；不含原例外文字與值)——
 * insert、insertBulk、save、del之data不可讀、各方法之option不可讀(不論有無數據)、selectByPk之pk不可讀者，發出一次error事件(data為null)後reject，不初始化、不讀寫資料庫；建構為同步throw；
 * 可讀而型別不符者照既有處理(data為5或null回n為0之空結果、建構之opt成員取預設值〔決定儲存位置之五鍵除外，見下〕、selectByPk(5以外之非字串)回null)；
 * 容器可讀而成員為存取器或陷阱拋錯者(option.instance、option.returnList、option.autoInsert，建構opt之成員；chkReadable不呼叫存取器)同樣轉固定詞彙invalid option.成員名: must be a readable value、invalid opt.成員名: must be a readable value，
 * 不轉出存取器拋出之文字(例外：opt.logDetail與opt.funLog由wsemi之getDiag處置，診斷出口永不失敗[dspec C15]，其存取器或get陷阱拋錯者視為未給[用預設]，建構成功，不throw；本套件於建構時讀取並複製全部選項[第66項]，此二鍵之讀取包try；值本身不可讀者原樣複製，亦由getDiag處置)；
 * 複製階段(copyRows與攤平)之不可讀值——不論頂層或巢狀(列之id與欄位值、陣列之元素、存取器拋錯)、不論原因(原型為null之Date、過深之巢狀、緩衝區已分離或已縮小至容不下所指範圍之位元組值等無法複製者亦同)——同樣發出一次error事件(data為null)後reject固定詞彙invalid data: must be a readable value，資料庫不變；
 * 複製成功而判為沒有資料者(如型別標籤之讀取拋錯之函數)，於該分支內以chkReadable分辨：不可讀者同上(固定詞彙invalid data、error事件恰一次且data為null)，可讀而型別不符者(5、null、空物件、空陣列等)照既有回空結果，有效輸入不多讀；
 * find之不可讀由wsemi之cvOrmFind處置(invalid find)
 * 註: 決定儲存位置之設定(見sgud/rule/rulebook_io.md之R-STOREOPT，w-orm系列統一規格T14)：opt.url、opt.db、opt.cl、opt.storage、opt.fdModels給了而不是有內容之字串者(空字串、數值、物件、String包裝物件等)，
 * 建構時同步throw而不改用預設，否則資料寫進沒有人指定之位置而沒有任何提示；先於任何檔案、資料夾與執行檔之動作，訊息為固定詞彙且不回顯值；undefined與null為未給，用預設。只有空白之字串為有內容
 * 註: Jet之字串等值由其排序規則決定(不分大小寫、忽略尾端半形空白、全半形、假名與增補平面字元等)，良構字串亦可能相等：'a'、'a'+emoji、'a'+U+FFFD為同一主鍵
 * (selectByPk('a'+emoji)命中'a'，del可刪到'a')，與大小寫同屬設計，套件不改變(要精確比對須由資料庫端另處理)
 * 註: 診斷輸出與遮罩一律用wsemi之共用模組(getDiag、getDiagSecrets、maskDiagUrl，規則見wsemi之R-DIAG-01與主控dspec〈診斷輸出與遮罩〉)。
 * 對外錯誤值(整批reject、error事件之訊息、逐筆結果之err)凡為外來值(Jet引擎與connMDB.exe之錯誤文字、執行檔之取得或執行失敗、sequelize、呼叫端數據之getter或toString等)者，
 * 整批reject與error事件經diag.err(wsemi之maskDiagErr)、逐筆err於建立時經diag.mask：只遮憑證(連線字串、密碼與帳號:密碼〔至少4字元〕、mdb://之後整段)，不遮單獨帳號與資料庫檔案路徑；
 * 含憑證者為遮罩後之副本(錯誤類別與instanceof不變，訊息之憑證為***)，否則為原值；本套件以固定詞彙組成之訊息(invalid find、invalid data、can not import model等)原樣交出(固定字串經遮罩挖空可反推短密碼)；
 * error事件與逐筆err之文字取自wsemi之getErrorMessage，取不到訊息者為unknown error
 * 註: 二進位欄與位元組值(見sgud/rule/rulebook_bytes.md之R-BYTES)：model宣告為二進位(BLOB、STRING與CHAR之BINARY、名稱含blob、binary、image之字串型別)且於Jet為二進位之欄，
 * 存入Buffer、型別陣列、DataView、ArrayBuffer、SharedArrayBuffer所指範圍之位元組，字串以UTF-8、有限數字之陣列以各元素之低8位元存入，讀回為Buffer；其他值不可存入。
 * 其他欄不可存入位元組值，任何欄皆不可存入Blob。一列內各二進位欄合計至多1500000位元組。
 * 不可存入者insert與insertBulk整批reject且不寫入，save該筆ok為0並附err，訊息為固定詞彙且不回顯值：
 * invalid data: bytes can not be stored at [data[索引].欄位名]、invalid data: a Blob can not be stored at […]、
 * invalid data: only bytes, a string or an array of numbers can be stored at […]、invalid data: bytes are too long at […], at most 1500000 bytes in one row。
 * 註: 沒有可寫入形式之值(見sgud/rule/rulebook_valform.md之R-VALFORM)：函數、Symbol、陣列，與沒有自己之文字寫法之物件(一般物件、Map、Set、Promise等)，於二進位欄以外之任何欄皆不可存入；
 * 有自己之文字寫法之物件(URL、RegExp、Error、自訂toString者)不可存入文字欄(含宣告為JSON者)，於數值、日期、布林欄由Jet換算其文字。宣告為JSON之欄於Jet為文字欄，物件須由呼叫端自行JSON.stringify，讀回為文字。
 * 處置與上列相同，訊息為invalid data: an object can not be stored at [data[索引].欄位名]，an object亦可為an array、a function、a symbol。
 * 逾欄寬者由Jet拒絕，不截斷。二進位欄不可作為select與delAll之條件。宣告為二進位之欄有給值時，寫入類函數多啟動一次執行檔以查詢其於Jet之欄型
 * 註: 每次啟動執行檔之時限為opt.queryTimeoutMs，逾時者結束執行檔及其子行程，該次操作reject訊息query timeout之Error(code為TIMEOUT)；
 * 寫入類操作逾時、或執行檔之結果檔讀不到(can not read result file of connMDB.exe)時，資料庫可能已改變而結果不明，不自動重試，須先查詢再決定是否重做；逾時後同一實例仍可繼續使用；
 * save每筆所需時間為insertBulk之20倍以上(已實測)，筆數多時宜分批呼叫或加大opt.queryTimeoutMs
 * 註: 寫入(insert、insertBulk、save、del、delAll)遇他方鎖定時該語句未生效(交易者已回滾)，等候後重做且只重做未生效者，間隔由100毫秒逐次加倍至3秒，自該次操作第一次遇鎖定起累計至opt.queryTimeoutMs為止(所限者為等候時間，最後一次嘗試於上限到時開始，系統忙碌時可能略晚)；
 * 用盡後以Jet之錯誤結束(insert、insertBulk、delAll為reject，save、del為該筆ok為0並附err)。等候期間同一行程內其他操作依佇列順序等待(opt.useStable為true時各實例共用同一佇列)
 * 註: 執行檔整批失敗而沒有任何逐筆結果者，各函數(含save、del)皆以執行檔所給之原因整批reject，發出一次error事件，不發change事件
 * 註: 查詢結果讀取不完整(輸出檔不存在、讀不到、內容不合法或列數與執行檔回報者不同)時該次操作reject固定詞彙can not read query results of connMDB.exe，不回傳部分數據，亦不當成查無數據
 * 註: 每次啟動執行檔期間，中介檔(含連線設定，加密檔者含資料庫密碼)存在於作業系統之暫存資料夾，不論成敗與逾時皆於該次執行後刪除；行程被強制結束時可能留下，本套件不自動清除
 * 註: 呼叫當下取快照(見sgud/rule/rulebook_evt.md之R-CALLSNAP-01)：select與delAll之條件、selectByPk之主鍵、各函數之數據與option皆於呼叫當下讀取並複製，
 * 其後呼叫端改動原物件不影響該次操作，不論是否尚在佇列內等候；option只複製第一層，option.instance為原參考
 * 註: 檢核所見即寫入之值(見rulebook_evt.md之R-OWNDATA-01)：各列只看自有可列舉之欄位，繼承而來之存取器(含巢狀物件者)不被呼叫，自事件之數據讀取者為undefined
 * 註: 列之形狀(見rulebook_evt.md之R-ROWSHAPE-01)：一列為一般物件、類別實例或無原型物件；內建型別之物件(Date、Map、Blob、File、URL等)與其子類別之實例不是一列，帶有自有欄位者亦同；是否為陣列只看Array.isArray。批次中有不是一列之元素(null、數值、字串、陣列、內建型別之物件等)者，
 * insert、insertBulk、save於初始化之前整批reject固定詞彙invalid data[索引]: must be an object(發出一次error事件，不發change事件，資料庫不變)，以索引最小者為準；del為該筆ok為0(invalid data[索引].主鍵欄)。
 * 沒有數據者([]、[null]、['']、[NaN]、[[]]、沒有欄位之單一物件，與不在陣列內而不是一列之值)照回空結果；[{}]為一列未帶主鍵之資料
 * 註: 儲存格式無法表示之值：數值欄之NaN、Infinity、-Infinity存為空值(NULL)而不報錯，須分辨者於寫入前自行檢查；用於select與delAll之條件則拒絕
 * 註: CURRENCY與DECIMAL欄之值讀回為JavaScript數字，約15位有效數字，逾此者為近似值，不限主鍵欄；須精確者以文字欄存放
 * 註: change事件於操作整批成功後發出，含0筆異動者(實際筆數看其結果)；error事件於整批性錯誤或逐筆失敗時發出。各訂閱函數依註冊順序皆被呼叫，
 * 其拋錯或回傳被拒絕之Promise者只輸出一次診斷(change handler threw、error handler threw)，不影響其他訂閱函數與該次操作，套件不等待其完成(見rulebook_evt.md之R-EVSEND-01)；
 * 結果為深層複本，訂閱函數改寫時不影響呼叫端所得之回傳值
 * 註: 各函數自行建立之實例於結果定案後關閉，關閉失敗不改變結果，只輸出診斷(sequelize close failed)
 *
 * @class
 * @param {Object} [opt={}] 輸入設定物件，undefined與null為未給，給了而不是物件者建構時拋出Error('invalid opt: must be an object')，預設{}
 * @param {String} [opt.url='mdb://username:password'] 輸入連接資料庫字串，資料庫僅可選'mdb'，undefined與null為未給，給了而不是有內容之字串者建構時拋出Error('invalid opt.url: must be a non-empty string')，預設'mdb://username:password'。opt.useEncryption為true時帳號與密碼各自以百分比編碼書寫並於解碼後使用(以encodeURIComponent編碼)，下列各項拋出invalid username or password in opt.url：無法解碼、解碼後含NUL或孤立代理、mdb://之後有未編碼之@或://(須寫為%40、%3A%2F%2F)、解碼後之資料庫密碼(帳號:密碼)含分號或首尾為空白或以引號起首(不論是否編碼，Jet會截斷、去除或視為引號，令檔案之密碼與所給者不同，須改用其他密碼)、以引號結尾或含tab與換行以外之控制字元(檔案建得出而開不了，亦須改用其他密碼)；為false時不使用帳密，不解碼亦不檢核，://之後可為空或任何文字(如mdb://)。解析失敗時建構函式拋出之Error訊息為`原因, opt.url[遮罩後連線字串]`(前綴與Error型態不變)：回顯經wsemi之maskDiagUrl，scheme為mdb(不分大小寫)者為`mdb://***`(://之後一律不回顯，連線字串無主機，@之後可能是密碼之後半)，其餘(其他scheme、無://者、非字串)一律為`***`；`dialect[…] is not mdb`之dialect只回顯已知方言名(mdb、mssql、sqlite、mysql、mariadb、postgres，不分大小寫，回顯小寫形)，其餘(未知方言、看似scheme之秘密、無://者)一律為`***`
 * @param {String} [opt.storage='./worm.mdb'] 輸入mdb資料庫檔案位置字串，undefined與null為未給，給了而不是有內容之字串者建構時拋出Error('invalid opt.storage: must be a non-empty string')，任一段以點結尾者與最末段以半形空白結尾者亦拋出(invalid opt.storage: must not end with a dot、invalid opt.storage: must not end with a space)，解析為絕對路徑後不得含分號(invalid opt.storage: must not contain a semicolon)，預設'./worm.mdb'
 * @param {Boolean} [opt.useEncryption=false] 輸入是否使用加密保護，型別為布林值，預設false
 * @param {String} [opt.db='worm'] 輸入使用資料庫名稱字串，mdb並不需要給只是配合w-orm系列統一設定，undefined與null為未給，給了而不是有內容之字串者建構時拋出Error('invalid opt.db: must be a non-empty string')，預設'worm'
 * @param {String} [opt.cl='test'] 輸入使用資料表名稱字串，undefined與null為未給，給了而不是有內容之字串者建構時拋出Error('invalid opt.cl: must be a non-empty string')，預設'test'
 * @param {String} [opt.fdModels='./models'] 輸入資料表設定檔所在資料夾字串，undefined與null為未給，給了而不是有內容之字串者建構時拋出Error('invalid opt.fdModels: must be a non-empty string')，任一段以點結尾者亦拋出(invalid opt.fdModels: must not end with a dot)，相對路徑於建構時解析為絕對路徑(同opt.storage)，預設'./models'
 * @param {String} [opt.modelType='js'] 輸入資料表設定檔類型字串，可有'js'、'json'(區分大小寫)，預設'js'，其他值視為未給而用預設
 * @param {Boolean} [opt.logging=false] 輸入是否紀錄記憶體過濾表實際執行的sql指令布林值，預設false。為true時預設只輸出敘述種類(如SELECT)，不輸出sql全文：select之過濾表以INSERT寫入各列欄位值、以WHERE帶入條件值，需搭配opt.logDetail或opt.funLog才取得sql全文，有洩漏個資之風險，僅供除錯使用(送往Jet引擎之語句不在此紀錄)
 * @param {Boolean} [opt.logDetail=false] 輸入是否於console輸出遮罩後之診斷細節布林值，預設false，須為true才生效(型別錯誤者視同false；存取器或get陷阱拋錯者亦視同未給，建構成功)。診斷輸出由wsemi之getDiag實作(選項語意見其說明)：console預設只含固定標籤與不含個資之摘要(safe只留stmt、mode、name、type、errType、errCode)；為true時改為(標籤, 遮罩後之細節)(訂閱函數拋出之錯誤、opt.logging之sql全文、genModelsByTabs之檔案路徑與存檔錯誤等)，有洩漏個資之風險，僅供除錯使用。細節中之連線字串、帳號、密碼、帳號:密碼與資料庫檔案路徑以***遮罩
 * @param {Function} [opt.funLog=null] 輸入診斷輸出函數(label, safe, detail)，預設無，須為函數才生效(型別錯誤者視同未給；存取器或get陷阱拋錯者亦視同未給，建構成功)。給予時診斷輸出只交給它而不寫console(logDetail不作用)：label為固定標籤字串，safe為摘要物件(可能為undefined)，detail為遮罩後之細節拷貝(wsemi之maskDiagCopy；可能無此引數)。函數拋錯被吞下，回傳之原生Promise標記已處理，不影響各操作之結果
 * @param {String} [opt.pk='id'] 輸入數據主鍵字串，預設'id'
 * @param {Boolean} [opt.autoGenPk=true] 輸入若數據主鍵欄位沒給時則自動給予隨機uuid，型別為布林值，預設true
 * @param {Boolean} [opt.useStable=true] 輸入是否使用穩定模式，使用佇列管理同時只能進行一種操作故會犧牲效能，型別為布林值，預設true
 * @param {Integer} [opt.queryTimeoutMs=300000] 輸入每次啟動執行檔之時限毫秒整數，有效值為1至2147483647之整數(可為數字字串)，其餘視為未給而用預設300000；一個操作可啟動執行檔多次，各次分別計時；兼作寫入遇他方鎖定時之累計等候上限(所限者為等候時間，最後一次嘗試於上限到時開始)
 * @returns {Object} 回傳操作資料庫物件，各事件功能詳見說明
 */
function WOrmMdb(opt = {}) {
    let ss
    let u


    //opt於建構開始時讀一次並複製為內部設定, 其後預設、檢核、解析與所有操作只使用此複本(第66項, 檢查之值即使用之值):
    //呼叫端其後改動原opt, 或存取器每次回傳不同值, 皆不影響本實例; 預設值亦不再寫回呼叫端之opt
    //取全部可列舉屬性(自有與繼承)與本套件讀取之選項名稱(無條件讀取, 不以in判定: 保留修改前一般屬性存取讀得到之行為, 如類別之getter、defineProperty定義之不可列舉選項、僅有get陷阱之Proxy),
    //每個名稱只讀一次, 以defineProperty定義(名稱為__proto__時不改動原型)
    //opt給了而不是物件者拒絕, null同undefined為未給(R-STOREOPT)
    chkOpt(opt)
    opt = opt ?? {}

    //curName, 目前讀取之成員名稱(讀取拋錯時供轉固定詞彙之名稱, 只認本套件讀取之選項名稱, 不回顯呼叫端自訂之鍵名)
    let optNames = ['url', 'db', 'cl', 'fdModels', 'modelType', 'logging', 'logDetail', 'funLog', 'pk', 'autoGenPk', 'useStable', 'storage', 'useEncryption', 'queryTimeoutMs']
    let curName = ''
    try {
        let names = new Set()
        for (let k in opt) {
            names.add(k)
        }
        for (let k of optNames) {
            names.add(k)
        }
        let o = {}
        for (let k of names) {
            curName = k
            let v
            if (k === 'logDetail' || k === 'funLog') {
                //opt.logDetail與opt.funLog交給wsemi之getDiag處置(診斷出口永不失敗, dspec C15; 第557項全族之例外): 其存取器或get陷阱拋錯者視為未給(複本為undefined, 用預設), 建構成功,
                //不throw亦不轉出拋出者之文字; 值本身不可讀(已撤銷之Proxy等)者原樣複製, 同由getDiag處置; 其餘選項名稱之讀取拋錯仍依A2轉固定詞彙(見catch)
                try {
                    v = opt[k]
                }
                catch (err) {
                    v = undefined
                }
            }
            else {
                v = opt[k]
            }
            Object.defineProperty(o, k, { value: v, writable: true, enumerable: true, configurable: true })
        }
        opt = o
    }
    catch (err) {
        //opt讀取即拋錯(第557項, R-READABLE; A1、A2): 一律轉固定詞彙, 不含原例外文字, 同步throw(建構之原失敗通道);
        //opt本身不可讀(已撤銷之Proxy、ownKeys或get陷阱拋錯者, 經chkReadable判定)為invalid opt: must be a readable value;
        //opt可讀(chkReadable不呼叫存取器)而成員為存取器或陷阱拋錯者為invalid opt.<名>: must be a readable value, 名只取本套件讀取之選項名稱(自訂鍵之成員拋錯者以opt計)
        if (chkReadable(opt, { ownKeys: true }) !== '' || !optNames.includes(curName)) {
            throw new Error('invalid opt: must be a readable value')
        }
        throw new Error(`invalid opt.${curName}: must be a readable value`)
    }


    //chkOptReadable, opt之成員值為呼叫端給的值: 判斷函數(isestr、isbol)回false後以chkReadable分辨「不可讀」與「可讀而型別不符」(第557項, R-READABLE):
    //不可讀者(已撤銷之Proxy、Symbol.toStringTag拋錯者等)建構時同步throw固定詞彙invalid opt.<名>: must be a readable value, 不被判為型別不符而改取預設值;
    //可讀而型別不符者(數字、String包裝物件、空字串等)依K3取預設值, 行為不變, 惟決定儲存位置之五鍵者拒絕(R-STOREOPT); 有效值為原始值, 探針不讀取其任何屬性(不多讀)
    let chkOptReadable = (k) => {
        if (chkReadable(opt[k]) !== '') {
            throw new Error(`invalid opt.${k}: must be a readable value`)
        }
    }


    //default, 決定儲存位置之五鍵(url、db、cl、fdModels、storage)此處只分辨不可讀者, 其餘於下方檢核(R-STOREOPT)
    chkOptReadable('url')
    chkOptReadable('db')
    chkOptReadable('cl')
    chkOptReadable('fdModels')
    if (!isestr(opt.modelType)) {
        chkOptReadable('modelType')
        opt.modelType = 'js'
    }
    if (!arrHas(opt.modelType, ['js', 'json'])) {
        opt.modelType = 'js' //非預期之值('jsonn'、'JSON'等)視為未給而改用預設, 與importModels實際載入者一致, 令載入失敗之訊息指向實際要找之檔名(同w-orm-reladb)
    }
    opt.logging = (opt.logging === true)
    if (!isestr(opt.pk)) {
        chkOptReadable('pk')
        opt.pk = 'id'
    }
    if (!isbol(opt.autoGenPk)) {
        chkOptReadable('autoGenPk')
        opt.autoGenPk = true
    }
    if (!isbol(opt.useStable)) {
        chkOptReadable('useStable')
        opt.useStable = true
    }
    if (iseint(opt.queryTimeoutMs, { use: 'timer', min: 1 })) { //有效值為1至2147483647之整數(計時器上限; 數字字串可), 其餘(0、負數、小數、Infinity、null等)視為未給而用預設(同w-orm-postgresql)
        opt.queryTimeoutMs = Number(opt.queryTimeoutMs)
    }
    else {
        chkOptReadable('queryTimeoutMs')
        opt.queryTimeoutMs = 300000
    }
    chkOptReadable('storage')


    //決定儲存位置之設定(R-STOREOPT, 統一規格T14; 同w-orm-reladb): 未給者(undefined、null)取預設, 給了而不是有內容之字串者拒絕, 不改用預設, 否則資料寫進沒有人指定之位置而沒有任何提示;
    //組成路徑者(storage、fdModels)之任一段以點結尾者亦拒絕(Windows去除該點而與另一名稱為同一處), storage之檔名以空白結尾者同;
    //含孤立代理碼元者拒絕(第66項, R-WF): 資料表名、欄位名與檔案路徑經UTF-8轉換後孤立代理碼元被改寫為U+FFFD, 不同名稱會指向同一個資料表、欄位或同一個mdb檔(opt.pk亦會進入錯誤訊息之路徑);
    //須先於opt.url之解析(其錯誤訊息會回顯opt.url); 訊息為固定詞彙且不回顯值, 此處不檢NUL(不屬本規則)
    opt.db = getLoc('db', opt.db, 'worm', noPath)
    opt.cl = getLoc('cl', opt.cl, 'test', noPath)
    opt.url = getLoc('url', opt.url, 'mdb://username:password', noPath)
    opt.storage = getLoc('storage', opt.storage, './worm.mdb')
    opt.storage = getLoc('storage', opt.storage, null, chkFileName)
    opt.fdModels = path.resolve(getLoc('fdModels', opt.fdModels, './models')) //同opt.storage於建構時解析為絕對路徑, 其後改變工作目錄不改讀他處
    let whyPk = chkOrmStr(opt.pk, { nul: false })
    if (whyPk !== null) {
        throw new Error(`invalid opt.pk: ${whyPk}`)
    }

    //storageRaw, 呼叫端給予之原形式(診斷細節之儲存路徑遮罩兼用原形式與絕對路徑)
    let storageRaw = opt.storage
    opt.storage = path.resolve(opt.storage)
    if (opt.storage.includes(';')) { //連線字串以分號分隔各項而無從跳脫(已以真實之Jet實測); 工作目錄之路徑含分號者亦同
        throw new Error('invalid opt.storage: must not contain a semicolon')
    }
    if (!isbol(opt.useEncryption)) {
        chkOptReadable('useEncryption')
        opt.useEncryption = false
    }


    //ee, 採wsemi之evem(即eventemitter3), 其於'error'無監聽者時僅回傳false而不拋出,
    //故本套件之操作行為不因呼叫端有無註冊監聽而改變; Node內建之EventEmitter具該拋出語義, 不可用
    let ee = evem()


    //opt.url解析失敗一律拋出, 因其屬呼叫端未履行契約, 且解析失敗後各函數皆無從運作,
    //建構為同步而無從以Promise.reject回報, 拋出即為reject之同步對應;
    //若僅console.log而回傳未綁定各函數之ee, 錯誤不經任何管道抵達呼叫端, 呼叫端僅得到
    //[w.select is not a function]之無關訊息, 與本規格[錯誤不得靜默]之通則相違
    //訊息前綴與Error型態不變, 回顯之opt.url經wsemi之maskDiagUrl(R-DIAG-06; dspec Q2): scheme為mdb者mdb://***, 其餘***, 帳號、密碼與主機皆不出現(未捕獲時Node會把訊息印到stderr);
    //maskDiagUrl為純函數, 不依賴尚未建立之diag; 本訊息為固定詞彙, 不經diag.err
    let throwUrlErr = (msg) => {
        throw new Error(`${msg}, opt.url[${maskDiagUrl(opt.url, { schemes: SCHEMES })}]`)
    }


    //dialect
    let dialect
    ss = split(opt.url, '://')
    dialect = get(ss, 0, null)
    if (!dialect) {
        throwUrlErr('no dialect in opt.url')
    }
    if (dialect !== 'mdb') {
        //dialect取自第一個://之前, 可能是帳密(無://時即整串opt.url, 或看似scheme之秘密), 故經maskDialect只回顯已知方言名(R-DIAG-06)
        throwUrlErr(`dialect[${maskDialect(opt.url)}] is not mdb`)
    }
    u = get(ss, 1, '') //另存給後面使用
    let isBare = size(ss) < 2 //只有方言名而沒有://


    //username, password
    let username
    let password
    if (opt.useEncryption && (size(split(opt.url, '://')) > 2 || size(split(u, '@')) > 1)) {
        //用到帳密而網址內另有未編碼之://或@者, 帳密會被截短而與所給者不同(同w-orm-reladb); 未加密者不使用帳密, 不檢核
        throwUrlErr('invalid username or password in opt.url')
    }
    ss = split(u, '@')
    u = get(ss, 1, '') //另存給後面使用
    ss = get(ss, 0, '')
    ss = split(ss, ':')
    if (isBare || (opt.useEncryption && size(ss) !== 2)) {
        throwUrlErr('invalid username or password in opt.url')
    }
    username = get(ss, 0, '')
    password = get(ss, 1, '')
    let credRaw = { username, password } //網址內所寫之形式, 供診斷輸出之秘密使用
    if (opt.useEncryption) { //用到帳密者其值以百分比編碼書寫, 各自解碼後使用(同w-orm-reladb); 未加密者不使用帳密, 不解碼亦不檢核
        try {
            username = decodeURIComponent(username)
            password = decodeURIComponent(password)
        }
        catch (err) {
            throwUrlErr('invalid username or password in opt.url')
        }
        if (chkOrmStr(username) !== null || chkOrmStr(password) !== null) { //解碼後含NUL者, 連線字串會於該處截斷
            throwUrlErr('invalid username or password in opt.url')
        }
        if (username === '') {
            throwUrlErr('invalid username in opt.url')
        }
        if (password === '') {
            throwUrlErr('invalid password in opt.url')
        }

        //check, 資料庫密碼(帳號:密碼)含分號、首尾為空白或以引號起首者, 於Jet連線字串內會被截斷、去除或視為引號, 檔案實際之密碼與所給者不同(已實測), 故不接受;
        //以引號結尾、或含空白類以外之控制字元者, 檔案建得出而任何操作皆開不了(連線字串不合規格, 已實測), 同樣不接受
        let pw = getDbPassword()
        if (pw.includes(';') || pw !== pw.trim() || /^["']|["']$|(?![\t-\r\u0085])\p{Cc}/u.test(pw)) {
            throwUrlErr('invalid username or password in opt.url')
        }
    }


    //diag, 診斷輸出之單一出口(R-DIAG): wsemi之getDiag實例, src內所有console輸出與傳給sequelize、w-orm-reladb之diag皆經此, src不得直接呼叫console;
    //預設只輸出固定標籤與safe摘要, opt.logDetail改為細節, opt.funLog取代console(getDiag於此讀一次opt.logDetail、opt.funLog, 其後不再讀);
    //秘密來源: opt.url、帳號與密碼(網址內所寫者與百分比解碼後者兩種形式; 含帳號:密碼, 即Jet加密檔之資料庫密碼)、資料庫檔案路徑(所給者與建構時之絕對路徑, 其正規化、file:網址等寫法由opt.expandPaths推導; 只用於診斷細節, 對外錯誤值不遮路徑, dspec Q3);
    //樣式mdbUrl: 文字內之mdb://之後整段不回顯(不依賴已知秘密; 帳密可含@與:)
    let diag = getDiag(opt, {
        secrets: getDiagSecrets({ urls: [opt.url], username: [credRaw.username, username], password: [credRaw.password, password], paths: [storageRaw, opt.storage] }, { expandPaths: true }),
        patterns: ['mdbUrl'],
        safeKeys: SAFE_KEYS,
    })


    //logSql, 傳給sequelize之logging函數(僅opt.logging為true時傳入, 為函數時sequelize不再以console.log輸出並免去logging:true之deprecation警告):
    //sequelize以(sql全文, 查詢選項)呼叫, 只取第一個引數; sql全文含記憶體過濾表之欄位值(INSERT)與條件值(WHERE), 故預設只輸出敘述種類, 全文僅logDetail與funLog之細節有
    let logSql = (sql) => {
        diag('sql', { stmt: getSqlStmt(sql) }, () => sql)
    }


    /**
     * 取資料庫密碼，加密檔之密碼組成為`${username}:${password}`
     *
     * @ignore
     * @returns {String} 回傳資料庫密碼字串，未使用加密時為空字串
     */
    function getDbPassword() {
        if (opt.useEncryption) {
            return `${username}:${password}`
        }
        return ''
    }


    /**
     * 產生Jet操作介面，全部啟動執行檔之處皆由此取得，令時限(opt.queryTimeoutMs)與中介檔刪除失敗之診斷一致
     *
     * 註: 中介檔經重試仍刪不掉者輸出一行診斷，不含路徑與內容(故不給細節函數)，不改變該次操作之結果(R-TEMPFILE-01)
     *
     * @ignore
     * @returns {Object} 回傳操作物件{run,query,execute,create}
     */
    function createJet() {
        return jetOpen({ path: opt.storage, password: getDbPassword() }, {
            timeoutMs: opt.queryTimeoutMs,
            onDelFailed: (err) => {
                diag('delete temporary files failed', { ...diag.brief(err) })
            },
        })
    }


    /**
     * 取對外之錯誤訊息字串，error事件之文字與逐筆結果之err皆只由此組出
     *
     * 註: 經wsemi之getErrorMessage，於任何輸入皆不拋錯；取不到訊息者回傳固定詞彙unknown error(同w-orm-reladb)
     * 註: 外來值之文字一律經diag.mask(R-DIAG)：取文字時可能執行該值之toJSON或toString，所得文字不在diag.err之檢查範圍內；
     * 固定詞彙(unknown error，以及own所指者)不遮，挖空固定字串可反推短密碼
     *
     * @ignore
     * @param {*} err 輸入錯誤值
     * @param {Boolean} [own=false] 輸入是否為本套件之固定詞彙或已遮罩之文字布林值，預設false
     * @returns {String} 回傳錯誤訊息字串
     */
    function getErrMsg(err, own = false) {
        let msg = getErrorMessage(err)
        if (msg === '') {
            return 'unknown error'
        }
        return own ? msg : diag.mask(msg)
    }


    /**
     * 取整批性錯誤之對外值，供整批reject與error事件使用(R-DIAG，dspec〈診斷輸出與遮罩〉D3)
     *
     * 註: 本套件以固定詞彙產生之錯誤原樣交出——經w-orm-reladb之ownErr登記之Error(本套件與其cvFind所拋、wsemi之cvOrmFind經normFind登記者)、
     * 本實例初始化失敗之si.err(已於initAdodb處置)、固定之字串訊息(jet.mjs之ERRS_JET、ERR_NOT_ARR)：固定字串經遮罩挖空可反推短密碼(如密碼為invalid時invalid find被切碎)
     * 註: 其餘(Jet引擎與connMDB.exe之錯誤文字、執行檔之取得或執行失敗、sequelize、呼叫端數據之getter或toString、Proxy陷阱等外來值)一律經diag.err，
     * 含憑證者為遮罩後之副本(錯誤類別與instanceof不變)，否則為原值；判定依來源登記而不依內容
     *
     * @ignore
     * @param {*} err 輸入捕獲之錯誤
     * @param {Object} [si=null] 輸入實例物件
     * @returns {*} 回傳對外值
     */
    function outErr(err, si = null) {
        if (isOwnErr(err)) {
            return err
        }
        if (typeof err === 'string' && (ERRS_JET.includes(err) || err === ERR_NOT_ARR || (si !== null && err === get(si, 'err')))) {
            return err
        }
        return diag.err(err)
    }


    /**
     * 取逐筆結果之err欄位: Jet引擎之錯誤文字屬外來值，於建立時即遮憑證(見getErrMsg)，令回傳值與error事件同源；無錯誤文字者為固定詞彙dflt(原樣)
     *
     * @ignore
     * @param {Object} rr 輸入Jet之逐筆結果
     * @param {String} dflt 輸入無錯誤文字時之固定訊息
     * @returns {String} 回傳錯誤訊息字串
     */
    function getJetErrMsg(rr, dflt) {
        let e = get(rr, 'error')
        if (e === undefined) {
            return dflt
        }
        return getErrMsg(e)
    }


    /**
     * 發出change事件，每個訂閱函數皆被呼叫，其拋錯或回傳被拒絕之Promise者各輸出一次診斷，不影響其他訂閱函數與本次操作之結果(R-EVSEND-01)
     * 註: 結果以複本交給訂閱函數，訂閱函數改寫時不影響呼叫端所得之回傳值；無訂閱者時不複製
     *
     * @ignore
     * @param {String} mode 輸入操作別字串
     * @param {Object|Array|null} data 輸入本次操作之數據
     * @param {Object|Array} res 輸入本次操作之結果
     * @returns {undefined} 無回傳值
     */
    function emitChange(mode, data, res) {
        let funError = (err) => diag('change handler threw', { mode, ...diag.brief(err) }, () => err)
        if (ee.listenerCount('change') > 0) {
            evEmit(ee, 'change', [mode, data, cloneDeep(res)], { funError })
        }
    }


    /**
     * 發出error事件，操作發生錯誤時發出，錯誤訊息一律轉為字串
     * 註: 事件僅為附加通知，所送出之資訊必另有正規管道——整批性錯誤經Promise.reject，逐筆失敗經該筆之err欄位
     * 註: err須為已處置之對外值(整批者經outErr、逐筆者經getJetErrMsg或為固定詞彙)，令訊息與reject、逐筆err同源(R-DIAG)；data為呼叫端之輸入，原樣送出
     * 註: 字串者(逐筆err、匯入model失敗之訊息、經diag.err之外來字串)與ownErr登記者不再遮罩；其餘為外來之錯誤值，其文字由getErrMsg遮罩
     * 註: 每個訂閱函數皆被呼叫，其拋錯或回傳被拒絕之Promise者各輸出一次診斷，不影響其他訂閱函數與本次操作之結果(R-EVSEND-01)
     * 註: 正常結果不得發出本事件，如insert全數已存在、save合併後內容相同、del主鍵未命中、selectByPk查無數據
     *
     * @ignore
     * @param {String} mode 輸入操作別字串
     * @param {Object|Array|null} data 輸入本次操作之數據
     * @param {Error|String} err 輸入錯誤物件或字串
     * @returns {undefined} 無回傳值
     */
    function emitError(mode, data, err) {
        let funError = (errEmit) => diag('error handler threw', { mode, ...diag.brief(errEmit) }, () => errEmit)
        evEmit(ee, 'error', [mode, data, getErrMsg(err, isstr(err) || isOwnErr(err))], { funError })
    }


    /**
     * 輸出關閉失敗之診斷，用於關閉失敗不得改寫結果或取代原錯誤之處(R-LIFE-05)
     *
     * @ignore
     * @param {String} mode 輸入操作別字串
     * @param {*} err 輸入關閉失敗之錯誤值
     * @returns {undefined} 無回傳值
     */
    function diagCloseFailed(mode, err) {
        diag('sequelize close failed', { mode, ...diag.brief(err) }, () => err)
    }


    /**
     * 關閉本次操作自行建立之實例；此時操作之結果已定案，關閉失敗只輸出診斷，成功者照樣resolve，失敗者照樣以原錯誤reject
     *
     * @ignore
     * @param {Object} si 輸入實例物件
     * @param {String} mode 輸入操作別字串
     * @returns {Promise} 回傳Promise，恆resolve
     */
    async function closeSi(si, mode) {
        try {
            await si.close()
        }
        catch (err) {
            diagCloseFailed(mode, err)
        }
    }


    /**
     * 不可讀之固定詞彙(第557項, R-READABLE)：呼叫端給的值經wsemi之chkReadable判為不可讀(讀取即拋錯)者，不含原例外文字與值
     *
     * @ignore
     * @param {String} name 輸入該輸入之名稱(data、option、option.成員名、pk)
     * @returns {Error} 回傳經ownErr登記之Error，訊息為invalid 名稱: must be a readable value
     */
    function ownUnreadable(name) {
        return ownErr(`invalid ${name}: must be a readable value`)
    }


    /**
     * 入口階段(option與data之讀取)之整批性錯誤：依原失敗通道，發出一次error事件後reject，不初始化、不讀寫資料庫(第557項, R-READABLE)
     *
     * 註: error事件之data為null(不把不可讀之值交給訂閱函數)；呼叫端皆傳入本套件之固定詞彙錯誤(ownUnreadable，原樣交出)，outErr為防禦(不轉出外來文字)
     *
     * @ignore
     * @param {String} mode 輸入操作別字串
     * @param {*} err 輸入捕獲之錯誤
     * @returns {Promise} 回傳rejected Promise
     */
    function rejectIn(mode, err) {
        let e = outErr(err)
        emitError(mode, null, e)
        return Promise.reject(e)
    }


    /**
     * 於呼叫當下讀取option各成員而成快照(R-CALLSNAP-01)：其後呼叫端改動option，不影響本次操作
     *
     * 註: 只取第一層，instance為原參考；依各函數讀取之次序，有不可讀者即止，其錯誤由getOpt於取用時拋出，令失敗之通道與先後不變
     * 註: 讀取拋錯者一律轉固定詞彙而不轉出拋出者之原訊息(第557項, R-READABLE；A1、A2)：option本身讀取即拋錯而經chkReadable判為不可讀者(已撤銷之Proxy、get陷阱與Symbol.toStringTag拋錯者)
     * 為invalid option: must be a readable value；option可讀(chkReadable不呼叫存取器)而其成員為存取器或陷阱拋錯者為invalid option.<key>: must be a readable value
     *
     * @ignore
     * @param {String} mode 輸入操作別字串
     * @param {*} option 輸入呼叫端給的option
     * @returns {Object} 回傳快照，鍵為成員名，值為{v}或{err}
     */
    function snapOpt(mode, option) {
        let r = {}
        for (let k of KS_OPT[mode]) {
            try {
                r[k] = { v: get(option, k) }
            }
            catch (err) {
                r[k] = { err: ownUnreadable(chkReadable(option) !== '' ? 'option' : `option.${k}`) }
                break
            }
        }
        return r
    }


    /**
     * 自option之快照取成員值，不可讀者拋出快照所記之錯誤，由呼叫端經rejectIn依原失敗通道處置
     *
     * @ignore
     * @param {Object} option 輸入snapOpt所得之快照
     * @param {String} key 輸入成員名稱(本套件讀取之固定名稱: instance、returnList、autoInsert)
     * @param {*} def 輸入預設值
     * @returns {*} 回傳成員值
     */
    function getOpt(option, key, def) {
        let { v, err } = option[key]
        if (err !== undefined) {
            throw err
        }
        return v === undefined ? def : v
    }


    /**
     * 於呼叫當下檢核並複製查詢條件而成快照(R-CALLSNAP-01)：其後呼叫端改動條件，不影響本次操作
     *
     * 註: 檢核與複製為同一次走訪(cvOrmFind)：先以通用之深層複製取複本再檢核者，不可列舉之鍵於複製時即消失而存取器變為值，原應拒絕之條件會變寬而命中他列(如只有不可列舉之鍵者成為{}，即全部)
     * 註: 不合法者之錯誤由takeFind於取用時拋出，令失敗之通道與先後不變(option不可讀者先於條件)
     *
     * @ignore
     * @param {*} find 輸入呼叫端給的查詢條件
     * @returns {Object} 回傳{v}或{err}
     */
    function snapFind(find) {
        try {
            return { v: normFind(find) }
        }
        catch (err) {
            return { err }
        }
    }


    /**
     * 自查詢條件之快照取條件，不合法者拋出其錯誤
     *
     * @ignore
     * @param {Object} find 輸入snapFind所得之快照
     * @returns {Object} 回傳檢核後之條件複本
     */
    function takeFind(find) {
        if (find.err !== undefined) {
            throw find.err
        }
        return find.v
    }


    /**
     * 判定資料表內之主鍵存值是否可定位，供delAll核對命中數據之主鍵
     * 註: 輸入之主鍵值一律經normPk判定，本函數僅用於Jet回傳之存值(字串或有限數字)
     *
     * @ignore
     * @param {*} v 輸入主鍵存值
     * @returns {Boolean} 回傳是否可定位布林值
     */
    function isEffPk(v) {

        //非空字串
        if (isestr(v)) {
            return true
        }

        //有限數值, 含0
        if (typeof v === 'number' && Number.isFinite(v)) {
            return true
        }

        return false
    }


    /**
     * 取資料表之主鍵欄型別類別
     *
     * @ignore
     * @param {Object} md 輸入資料表model物件
     * @returns {String} 回傳'str'、'int'、'flt'或'other'
     */
    function getMdPkType(md) {
        return getPkType(get(md, ['rawAttributes'], {}), opt.pk)
    }


    /**
     * 寫入或刪除前逐筆檢核主鍵與資料之良構(第66項, 見sgud/rule/rulebook_data.md之R-WF)
     *
     * 註: 主鍵字串含NUL或孤立代理、資料之鍵名與字串值(含巢狀與陣列元素)含孤立代理者不合格; 值之NUL不拒; 判定單一擁有者為wsemi之chkOrmStr與chkOrmData
     * 註: 同一筆主鍵先於資料, 逐筆結果各自保留: insert與insertBulk取索引最小者整批reject, save與del該筆ok為0且其餘筆照常
     * 註: 訊息為固定詞彙且不回顯值: invalid id: 原因 at [data[索引].主鍵欄]、invalid data: 原因 at [路徑]
     * 註: 檢查之值即使用之值: 輸入須為呼叫當下之快照(見snapData與flatRow: 各列為只含自有可列舉資料屬性之複本，
     * 其後不再有存取器或原型鏈上之讀取, 呼叫端其後改動原物件、原型或存取器之副作用皆不影響本函數所檢與其後所寫; 本即純資料之列保留Object.prototype為原型,
     * 沒有自有主鍵欄者已由flatRow於該列遮蔽, 見R-PKOWN-01);
     * 巢狀值所繼承之存取器已由copyRows遮蔽(R-OWNDATA-01); 寫入SQL文字之字串另由getCmd.mjs之escVal最後防線把關, 令任何路徑皆不可能產出含孤立代理之常值
     * 註: 不是物件之元素沒有主鍵(R-ROWSHAPE-01): 寫入入口已先由chkRows整批拒絕, 至此只有del
     * 註: 須先於初始化(匯入model)、讀取與寫入; 檢核與讀取過程拋錯(存取器或Proxy陷阱拋出)原樣拋出, 由呼叫端以整批性錯誤處理
     *
     * 註: 寫入入口(withData為true)另檢「主鍵給了而非字串」(第557項, R-PKGIVEN)：未帶主鍵只有undefined、null、空字串三種(含鍵不存在), 依autoGenPk補值或拒絕(見procPk);
     * 給了而非有效主鍵(布林、物件、陣列、Date、BigInt、Symbol、NaN、±Infinity、String與Number包裝物件等)者一律不合格, 訊息invalid id: not a string or finite number at [data[索引].主鍵欄](固定詞彙, 不回顯值),
     * 不得靜默換成自動產生之主鍵寫入, 且不隨autoGenPk改變; 有限數字依主鍵欄型別為有效主鍵(見pk.mjs之normPk與R-PK-02, 與其他w-orm套件之差異見R-PKGIVEN)
     * 註: del(withData為false)之無效主鍵既有逐筆ok為0附invalid data[索引].主鍵欄(procPk之外之處置見del), 核實不改
     *
     * @ignore
     * @param {Array} rows 輸入數據陣列(呼叫當下之快照)
     * @param {Boolean} withData 輸入是否為寫入入口而一併檢核資料與給了而非字串之主鍵(insert、insertBulk、save為true, del為false)
     * @returns {Array} 回傳與rows等長之陣列, 合格者為null, 不合格者為訊息字串
     */
    function chkWf(rows, withData) {

        return map(rows, (v, k) => {

            //pk, 先於資料; 以陣列路徑取值, 主鍵欄名含.時不被拆成路徑(R-PATH-01, 本檔以opt.pk取值者皆同)
            let pkv = isRow(v) ? get(v, [opt.pk]) : undefined
            let why = chkPkWf(pkv)
            if (why !== null) {
                return `invalid id: ${why} at [data[${k}].${opt.pk}]`
            }

            //pk, 給了而非字串(R-PKGIVEN): 未帶(undefined、null、空字串)者不在此列, 由procPk依autoGenPk處置
            if (withData && pkv !== undefined && pkv !== null && pkv !== '' && normPk(pkv, 'other').kind === 'invalid') {
                return `invalid id: not a string or finite number at [data[${k}].${opt.pk}]`
            }

            //data
            if (withData) {
                let r = chkOrmData(v, { root: `data[${k}]` })
                if (r !== null) {
                    return `invalid data: ${r.reason} at [${r.path}]`
                }
            }

            return null
        })
    }


    /**
     * 取逐筆檢核結果中索引最小之不合格訊息, 供insert與insertBulk整批reject使用
     *
     * @ignore
     * @param {Array} msgs 輸入chkWf之回傳
     * @returns {String|null} 回傳訊息字串, 全數合格為null
     */
    function firstWf(msgs) {
        let m = msgs.find((v) => {
            return v !== null
        })
        return m === undefined ? null : m
    }


    /**
     * 把單筆數據之主鍵定為唯讀(第66項, 見sgud/rule/rulebook_data.md之R-WF-04)
     *
     * 註: 檢核與正規化後主鍵即為其後預讀、更新、刪除與撞鍵核對所用之值; 寫入語句產生過程會呼叫使用者程式碼(自訂toString等),
     * 其副作用若改動該列之主鍵(各列各自複製故不及於同批另一列, 見copyRows.mjs), 後續讀取會得到不同鍵而更新或刪除他列; 定為唯讀後此類賦值於嚴格模式下拋錯(整批性錯誤, 產生寫入語句之階段尚未寫入任何一筆)
     *
     * @ignore
     * @param {*} v 輸入單筆數據
     * @returns {*} 回傳輸入
     */
    function lockPk(v) {
        if (v !== null && typeof v === 'object') {
            try {
                Object.defineProperty(v, opt.pk, { writable: false, configurable: false })
            }
            catch (err) {}
        }
        return v
    }


    /**
     * 檢查並補齊單筆數據之主鍵
     * autoGenPk為true時未帶有效主鍵者自動產生，為false時往外拋
     * 註: 未帶有效主鍵屬呼叫端未履行契約而非某一筆資料本身之問題，故為整批性錯誤而不降級為該筆ok為0，
     * 若降級為逐筆結果，呼叫端易於整批resolve之下漏看，使[忘了給主鍵]靜默變成[少寫了幾筆]
     * 註: 本函數須於任何寫入之前一次對全部數據完成，令拋錯時同批之有效筆數亦不會被寫入
     * 註: 自動產生之主鍵值為字串，故補值前檢查主鍵欄位確為字串類型，不符者以明確訊息拋出，
     * 而非任由資料庫回報型別錯誤; 本套件之model定義於手上得知主鍵型別，故不適用T6之[套件無從得知主鍵型別]例外
     * 註: 有效主鍵依主鍵欄型別正規化後就地寫回數據(見pk.mjs之normPk)，令寫入值與其後各函數之比對值一致;
     * 型別不符者為呼叫端未履行契約，比照T6以整批性錯誤拋出(比照w-orm-postgresql之處置);
     * 不可能存在者(字串類主鍵超過255字元)於insert與insertBulk亦整批拋出，
     * 於save則回傳cannot為true，由save將該筆定為ok為0(autoInsert為false則n為0)而不送Jet
     * 註: 含NUL或孤立代理之主鍵已由chkWf先行檢出(insert、insertBulk整批reject，save該筆ok為0)，不會到達本函數；錯誤訊息不回顯主鍵值
     *
     * @ignore
     * @param {Object} md 輸入資料表model物件
     * @param {Object} v 輸入數據物件
     * @param {Number} k 輸入數據於陣列內之索引
     * @param {String} mode 輸入呼叫之函數名稱字串
     * @returns {Object} 回傳{v,cannot}，v為補齊或正規化主鍵之數據物件
     */
    function procPk(md, v, k, mode) {

        //normPk
        let pkv = get(v, [opt.pk])
        let r = normPk(pkv, getMdPkType(md))

        //check, 有效者寫回正規化值
        if (r.kind === 'ok') {
            v[opt.pk] = r.v
            return { v: lockPk(v), cannot: false }
        }

        //check, 型別不符
        if (r.kind === 'mismatch') {
            throw ownErr(`invalid data[${k}].${opt.pk}, type mismatch with pk column [${opt.pk}] in model [${opt.cl}]`)
        }

        //check, 不可能存在
        if (r.kind === 'cannot') {
            if (mode === 'save') {
                return { v: lockPk(v), cannot: true }
            }
            throw ownErr(`invalid data[${k}].${opt.pk}, can not be stored: exceeds 255 characters`)
        }

        //check, autoGenPk為false時主鍵須由呼叫端自備
        if (!opt.autoGenPk) {
            throw ownErr(`invalid data[${k}].${opt.pk}, autoGenPk is false`)
        }

        //at
        let at = get(md, ['rawAttributes', opt.pk])
        if (!iseobj(at)) {
            throw ownErr(`can not find pk column [${opt.pk}] in model [${opt.cl}]`)
        }

        //check, 自動產生之主鍵值為字串, 主鍵欄位須為字串類型方能容納
        let tp = get(at, 'type.key', '')
        if (!arrHas(tp, TPS_STR)) {
            throw ownErr(`autoGenPk is true but pk column [${opt.pk}] in model [${opt.cl}] is [${tp}], auto generated pk is a string, need to set autoGenPk to false and supply pk by caller`)
        }

        //genIDSeq, 為UUIDv7格式而具單調遞增性, 主鍵接近順序遞增可減少索引頁面分裂
        v[opt.pk] = genIDSeq()

        return { v: lockPk(v), cannot: false }
    }


    /**
     * 初始化操作實例
     *
     * 註: connMDB.exe為one-shot程序，每次呼叫各自開啟與關閉連線，故實例本身不持有資料庫連線；
     * sequelize僅用於匯入models以取得欄位定義，不承載任何數據
     * 註: 每個實例自帶其sequelize(區域變數)，close只關閉自己的且可重複呼叫(只關閉一次，每次皆回傳同一個Promise)，
     * 故useStable為false之並行呼叫、重複init皆各自釋放，不會被後建者覆寫而漏關或被誤關；close之後不再使用該實例
     *
     * 註: err為匯入model失敗之訊息字串(無失敗為null): model檔不存在者為本套件之固定詞彙, 存在而載入失敗者另附原因(只遮憑證), 其他外來之失敗(sequelize之建立)亦只遮憑證(R-DIAG);
     * jet為內部之Jet介面(供以option.instance傳回本套件之各函數), 由呼叫端直接呼叫時其錯誤文字為原文(已知限制LDG12)
     * 註: 由呼叫端直接呼叫之close於關閉失敗時reject；各函數自行建立之實例關閉失敗時不改變該函數之結果，只輸出診斷(見closeSi)
     *
     * @memberOf WOrmMdb
     * @returns {Promise} 回傳Promise，resolve回傳實例物件{mds,jet,err,close}，reject回傳錯誤訊息
     */
    async function initAdodb() {
        let err = null

        //jet, 透過connMDB.exe操作, 使用Windows內建Jet 4.0引擎, 目標機不需安裝任何東西
        //查詢結果由exe逐列串流寫jsonl, 不受exe程序記憶體限制, 可支援至mdb格式上限(2GB)
        let jet = createJet()

        //initSequelize, 匯入失敗屬影響本次操作全部數據之整批性錯誤
        //err為字串, 各函數以之整批reject(與init回傳之err同): 匯入失敗之訊息(字串; 載入失敗之原因已由getErrMsg遮罩)原樣, 其餘(sequelize之建立失敗等外來值)經getErrMsg遮罩(R-DIAG)
        let sequelize = null
        let mds = null
        await initSequelize(opt, logSql, {
            getErrMsg,
            onCloseFailed: (e) => {
                diagCloseFailed('init', e)
            },
        })
            .then((r) => {
                sequelize = r.sequelize
                mds = r.mds
            })
            .catch((e) => {
                err = isstr(e) ? e : getErrMsg(e)
            })

        //closeCore, 關閉失敗(sequelize之錯誤, 外來值)經diag.err: 由呼叫端直接呼叫時即為其reject之值(R-DIAG); 各函數於finally經closeSi呼叫, 只輸出診斷
        let closeCore = async () => {
            if (sequelize === null) {
                return
            }
            try {
                await sequelize.close()
            }
            catch (e) {
                throw diag.err(e)
            }
        }

        //pmClose, 首次呼叫close所得之Promise, 其後每次皆回傳同一個, 令關閉進行中與關閉失敗後再呼叫者亦得實際之結果(R-LIFE-06)
        let pmClose = null

        return {
            mds,
            jet,
            err,
            close: () => {
                //closeCore於then內才執行, 令其執行途中再呼叫close者亦得同一個
                pmClose = pmClose ?? Promise.resolve().then(closeCore)
                return pmClose
            },
        }
    }


    /**
     * 寫入前整批檢核各筆數據之日期值並正規化(見dateRange.mjs與sgud/rule/rulebook_data.md之R-DATE)
     *
     * 註: 須於procPk之後、任何寫入之前對全部筆數一次完成，令任一筆越界或無效時同批皆不寫入、資料庫不變(含save之autoInsert為false與不會寫入者)；
     * 訊息為invalid data: date is not a valid time in years 100-9999 at [data[索引].欄位名]，不回顯值，經既有catch發error事件後reject
     * 註: 就地改寫data(為呼叫當下之快照): Date換成一般Date，DATE/DATEONLY欄之無時區日期時間字串與含Z或偏移之ISO字串正規化後再寫入
     *
     * @ignore
     * @param {Object} md 輸入model物件
     * @param {Array} cols 輸入資料表欄位名陣列
     * @param {Array} data 輸入數據陣列
     */
    function chkDates(md, cols, data) {
        let dateCols = new Set(cols.filter((c) => {
            let k = get(md, ['rawAttributes', c, 'type', 'key'], '')
            return k === 'DATE' || k === 'DATEONLY'
        }))
        let r = normDates(data, cols, dateCols)
        if (r !== null) {
            throw ownErr(`invalid data: date is not a valid time in years ${YEAR_MIN}-${YEAR_MAX} at [data[${r.k}].${r.col}]`)
        }
    }


    /**
     * 查詢並回傳各列，二進位欄之值為Buffer(R-BYTES-03)
     *
     * 註: 執行檔以base64字串輸出二進位欄，單看輸出分不出其與文字欄，故於同一次啟動內查詢model宣告為二進位之各欄於Jet是否為二進位；沒有宣告者只送原查詢
     *
     * @ignore
     * @param {Object} si 輸入實例物件
     * @param {Object} md 輸入model物件
     * @param {String} sql 輸入查詢語句
     * @returns {Promise} 回傳Promise，resolve回傳{rows,bins}，bins為二進位欄之欄位名集合，查詢失敗時reject
     */
    async function queryRows(si, md, sql) {
        let decls = getDeclBins(get(md, ['rawAttributes']), getCols(md), opt.pk)
        if (size(decls) === 0) {
            return { rows: await si.jet.query(sql), bins: new Set() }
        }
        let r = await si.jet.run([{ type: 'query', sql }, ...getBinCmds(decls)])
        let rr = get(r, ['results', 0])
        if (!get(rr, 'ok')) {
            throw r.error
        }
        let bins = getBins(decls, r.results.slice(1))
        return { rows: cvReadBins(rr.rows, bins), bins }
    }


    /**
     * 產生查詢各欄於Jet是否為二進位之指令，任一欄失敗不影響其他指令
     *
     * @ignore
     * @param {Array} decls 輸入model宣告為二進位之欄位名陣列
     * @returns {Array} 回傳指令陣列
     */
    function getBinCmds(decls) {
        return map(decls, (c) => {
            return { type: 'query', sql: getIsBin(opt.cl, c), stopOnError: false }
        })
    }


    /**
     * 由getBinCmds之各結果取得二進位欄之欄位名集合
     *
     * @ignore
     * @param {Array} decls 輸入model宣告為二進位之欄位名陣列
     * @param {Array} rrs 輸入各指令之結果陣列
     * @returns {Set} 回傳欄位名集合
     */
    function getBins(decls, rrs) {
        return new Set(decls.filter((c, j) => {
            return isBinRow(rrs[j])
        }))
    }


    /**
     * 寫入前檢核各筆之值能否存入：位元組值與Blob(R-BYTES)、沒有可寫入之形式者(R-VALFORM)，並換算二進位欄之值
     *
     * 註: 本套件不執行model之setter與hook，亦不採用預設值，所給之值即存入之值，故以所給之值判定
     * 註: 須先於chkDates，令save於日期欄收到位元組值時為該筆失敗而非整批reject
     * 註: 有宣告為二進位之欄且給了值時多啟動一次執行檔，以得知該欄於Jet是否為二進位；宣告為二進位而實為文字欄等者依一般欄位處置
     * 註: 不改寫data，令事件所帶之數據仍為呼叫端所給之值；寫入須用toRows所回傳之列，且於chkDates之後才取，令其含正規化後之日期
     *
     * @ignore
     * @param {Object} si 輸入實例物件
     * @param {Object} md 輸入model物件
     * @param {Array} cols 輸入資料表欄位名陣列
     * @param {Array} data 輸入數據陣列
     * @param {Boolean} bWhole 輸入是否任一筆不可存入即整批拒絕
     * @returns {Promise} 回傳Promise，resolve回傳{msgs,bins,toRows}，msgs為與data等長之訊息陣列(可存入者為null)，連線失敗時reject
     */
    async function chkBytes(si, md, cols, data, bWhole) {

        //binCols, texts, 宣告為二進位之欄與文字欄
        let attrs = get(md, ['rawAttributes'])
        let binCols = getDeclBins(attrs, cols, opt.pk)
        let texts = new Set(cols.filter((c) => {
            return isTextCol(attrs, c)
        }))
        let chkRow = (v, k, cs, bins) => {
            return cvRowBytes(v, cs, bins, `data[${k}]`, texts)
        }

        //rs, 先檢核宣告不為二進位之各欄, 令值沒有可寫入之形式者於送出任何語句之前即定案(R-VALFORM-02)
        let others = cols.filter((c) => {
            return !binCols.includes(c)
        })
        let bins = new Set()
        let rs = map(data, (v, k) => {
            return chkRow(v, k, others, bins)
        })

        //bRefused, 是否已可整批拒絕
        let bRefused = bWhole && rs.some((r) => {
            return r.bNoForm
        })

        //decls, 宣告為二進位且有任一筆給值之欄; 已定案之各筆不計, 已可整批拒絕者不須再查
        let decls = binCols.filter((c) => {
            return !bRefused && data.some((v, k) => {
                let x = get(v, [c])
                return !rs[k].bNoForm && x !== null && x !== undefined
            })
        })

        //bins, 查得二進位欄後, 未定案者再檢核全部欄位並換算
        if (size(decls) > 0) {
            let r = await si.jet.run(getBinCmds(decls))
            if (isBatchFailed(r)) {
                throw new Error(r.error)
            }
            bins = getBins(decls, r.results)
            rs = map(data, (v, k) => {
                return rs[k].bNoForm ? rs[k] : chkRow(v, k, cols, bins)
            })
        }

        return {
            msgs: map(rs, 'msg'),
            bins,
            toRows: () => {
                return map(data, (v, k) => {
                    return { ...v, ...rs[k].vs }
                })
            },
        }
    }


    /**
     * 取實例內之資料表model
     *
     * 註: 只取mds之自有屬性, 不以lodash之路徑字串取: 資料表名稱含.者會被拆成路徑, 名稱為constructor等者會取到Object.prototype上之值(R-MODELNAME-01)
     *
     * @ignore
     * @param {Object} si 輸入實例物件
     * @returns {Object} 回傳model物件
     */
    function getMd(si) {
        let md = Object.prototype.hasOwnProperty.call(si.mds, opt.cl) ? si.mds[opt.cl] : null
        if (!md) {
            throw ownErr(`can not find model [${opt.cl}]`)
        }
        return md
    }


    /**
     * 取資料表欄位名陣列
     *
     * 註: 與主鍵欄名只差大小寫之欄不取(Jet之欄名不分大小寫, 寫入該欄即改寫主鍵; R-PKNAME-01): 本套件匯入之model有此種欄者已於初始化時拒絕, 此處供以option.instance給予之model
     *
     * @ignore
     * @param {Object} md 輸入model物件
     * @returns {Array} 回傳欄位名陣列
     */
    function getCols(md) {
        return keys(get(md, ['rawAttributes'], {})).filter((c) => {
            return c === opt.pk || !isPkCol(c, opt.pk)
        })
    }


    /**
     * 查詢條件之入口檢核, select與delAll共用
     *
     * 註: 依系列條件白名單(wsemi之cvOrmFind, 見sgud/rule/rulebook_find.md之R-WL)檢核, 回傳全新之null原型深複本, 其後castPkFind與cvFind一律只讀複本(檢查之值即使用之值);
     * 未給、undefined與{}回傳無自有鍵之物件(代表全部), 其餘非條件物件、白名單外之運算子與值、異常結構一律拋錯invalid find: 原因 at [路徑], 不視為{}
     * 註: maxIn為2000, 因主鍵$in之每個元素需由Jet逐筆以=判定(約1.6ms/元素, 2000筆約3.6秒); maxList為999, 因SQLite運算式樹深度上限為1000;
     * w-orm-reladb之cvFind內建之檢核不提供maxIn注入, 故2000之上限須由本呼叫強制
     * 註: 於select與delAll之呼叫當下執行(見snapFind), 其錯誤於try內第一步拋出, 先於initAdodb(匯入model)、讀取與刪除, 令壞find不載入model、不開啟資料庫檔、不送SQL, 並經reject與error事件回報
     * 註: cvOrmFind之錯誤恆為固定詞彙(讀取條件時呼叫端拋出之例外亦轉為固定原因), 經markOwnErr登記令整批reject原樣交出(R-DIAG)
     *
     * @ignore
     * @param {*} find 輸入查詢條件
     * @returns {Object} 回傳查詢條件之複本, 無自有鍵代表全部
     */
    function normFind(find) {
        try {
            return cvOrmFind(find, { maxIn: MAX_IN, maxList: MAX_LIST })
        }
        catch (err) {
            throw markOwnErr(err)
        }
    }


    /**
     * 解析查詢條件內各主鍵值所命中之列序號, 由Jet判定等值
     *
     * 註: 先以全表數據之主鍵存值之快速鍵(kFast, 只會少判)對應; 對不上者(全半形、假名、非ASCII大小寫、長字串等變體)
     * 於單次exe往返內逐筆以=語句交Jet判定, 取回之存值再對應回全表數據之序號
     * 註: 不以JS仿製之等值鍵判定: 近似鍵多判則select/delAll命中Jet視為相異之列, 少判則$ne/$nin把Jet視為同鍵之列當成相異而刪除
     *
     * @ignore
     * @param {Object} si 輸入實例物件
     * @param {Array} data 輸入全表數據
     * @param {Array} vals 輸入正規化後之主鍵值陣列
     * @returns {Promise} 回傳Promise，resolve回傳函數(主鍵值→命中列之序號陣列)
     */
    async function resolvePkIdx(si, data, vals) {

        //keyOf, 區分型別之精確鍵
        let keyOf = (v) => {
            return `${typeof v}:${String(v)}`
        }

        //mExact, mFast, 存值→序號
        let mExact = new Map()
        let mFast = new Map()
        each(data, (row, i) => {
            let s = get(row, [opt.pk])
            if (s === null || s === undefined) {
                return
            }
            mExact.set(keyOf(s), i)
            mFast.set(kFast(s), i)
        })

        //res, 主鍵值→序號陣列
        let res = new Map()
        let unmatched = []
        each(vals, (v) => {
            let k = keyOf(v)
            if (res.has(k)) {
                return
            }
            let i = mFast.get(kFast(v))
            if (i !== undefined) {
                res.set(k, [i])
                return
            }
            res.set(k, [])
            unmatched.push(v)
        })

        //unmatched, 逐筆以=語句交Jet判定
        if (size(unmatched) > 0) {
            let r = await si.jet.run(map(unmatched, (v) => {
                return {
                    type: 'query',
                    sql: getSelectByPk(opt.cl, opt.pk, v),
                    stopOnError: false,
                }
            }))
            if (!r.ok) {
                throw new Error(r.error)
            }
            each(unmatched, (v, j) => {
                let is = []
                each(get(r, ['results', j, 'rows'], []), (row) => {
                    let i = mExact.get(keyOf(get(row, [opt.pk])))
                    if (i !== undefined) {
                        is.push(i)
                    }
                })
                res.set(keyOf(v), is)
            })
        }

        return (v) => {
            return res.get(keyOf(v)) || []
        }
    }


    /**
     * 由Jet取回全表數據後於記憶體內依條件過濾
     *
     * 註: Access之SQL方言不支援$in、$nin等條件，故不將條件送Jet而由記憶體過濾
     * 註: 主鍵之等值類條件由castPkFind改寫為命中列之序號(以resolvePkIdx由Jet判定)，故命中判定與selectByPk、insert、save、del一致；
     * 主鍵之範圍運算子仍於記憶體sqlite比對(近似)
     * 註: 其餘條件原樣交w-orm-reladb之cvFind轉譯(於queryMemory內)，不支援之運算子與無法轉譯之值reject(見sgud/rule/rulebook_find.md之R-FIND)
     * 註: find須為normFind回傳之複本(已依系列白名單檢核, 呼叫端不得傳入未經檢核之find)
     *
     * @ignore
     * @param {Object} si 輸入實例物件
     * @param {Object} find 輸入查詢條件物件，須為normFind回傳之複本
     * @param {String} mode 輸入呼叫之函數名稱字串，供過濾表關閉失敗之診斷使用
     * @returns {Promise} 回傳Promise，resolve回傳數據陣列(Jet原列)
     */
    async function findAll(si, find, mode) {

        //md
        let md = getMd(si)
        let attrs = get(md, ['rawAttributes'], {})
        let pkType = getMdPkType(md)

        //check, 條件引用model宣告為非白名單欄型(TIME、ENUM、JSON、BLOB等)之欄者一律拒收(R-FLOAT-07), 先於讀取全表與其後之任何寫入; select與delAll共用
        chkFindColKind(attrs, find)

        //data, 先查詢出access mdb內全部資料
        let { rows: data, bins } = await queryRows(si, md, getSelectAll(opt.cl))

        //check, 宣告為STRING.BINARY等而於Jet確為二進位之欄亦不可作為條件, 以BLOB之型別再檢一次, 仍先於任何寫入
        chkFindColKind({ ...attrs, ...Object.fromEntries(map([...bins], (c) => [c, { ...attrs[c], type: { key: 'BLOB' } }])) }, find)

        //attrsMem, 二進位欄不會被條件引用, 不放入記憶體過濾表
        let attrsMem = Object.fromEntries(Object.entries(attrs).filter(([c]) => {
            return !bins.has(c)
        }))

        //keys, 記憶體過濾表之原列序號欄名稱, 附加亂數令其不與使用者之欄位或條件同名
        let keys = genInnerKeys(attrs)

        //findPk, 於複本上單趟走訪: 主鍵等值類條件改寫為序號佔位條件, 其餘條件原樣保留, 於queryMemory內交cvFind轉譯; $ne與$nin之無效主鍵值於此拋出
        //註: opt.pk非model之屬性時不辨識主鍵條件, 主鍵名之鍵交cvFind以嚴格鍵拒收(否則近似之主鍵名繞過嚴格鍵, run02外審opus)
        //註: opt.pk亦須為Jet列實有之欄(connMDB.exe每列輸出全部欄位故取首列, 無列時無從得知; 與queryMemory之過濾表同法)且名稱完全相符; model與資料表欄名大小寫不符(model有id而資料表為ID)時,
        //主鍵條件若仍改寫為序號條件, 因取不到存值而被化簡為[查無此主鍵]或[全部], 令select漏查而delAll拒收(外審sol F03); 不辨識者交cvFind以嚴格鍵拒收
        let pkKey = Object.prototype.hasOwnProperty.call(attrs, opt.pk) && (data.length === 0 || Object.prototype.hasOwnProperty.call(data[0] || {}, opt.pk)) ? opt.pk : null
        let { find: findPk, slots } = castPkFind(find, pkKey, pkType, keys.wi)

        //vals, 整個find內之主鍵值
        let vals = []
        for (let s of slots) {
            vals.push(...s.vals)
        }

        //check, 相異主鍵值之總數上限: normFind只限制單一$in/$nin陣列(MAX_IN), 而每個kFast對不上之值需由Jet逐筆判定(約1.6ms),
        //分散於$or/$and內之多個陣列可使總數遠超單一陣列上限(實測98000值阻塞同行程之全域佇列328秒; 外審opus F3), 故於送Jet前就總數把關
        let nPk = new Set(vals.map((v) => `${typeof v}:${String(v)}`)).size
        if (nPk > MAX_IN) {
            throw ownErr(`invalid find: too many primary key values (> ${MAX_IN}) at [find]`)
        }

        //idxOf, 由Jet判定各主鍵值之命中列, 填入序號佔位
        let idxOf = await resolvePkIdx(si, data, vals)
        fillPkSlots(slots, idxOf)

        //queryMemory
        let rs = await queryMemory(opt, attrsMem, data, findPk, keys, logSql, (e) => {
            diagCloseFailed(mode, e)
        })

        return rs
    }


    /**
     * 查詢數據
     *
     * 使用須知:
     * 1. find未給、為undefined或為{}時回傳全部數據。
     * 2. 傳了值卻不是條件物件(null、陣列含[]與[{...}]、字串、數值、布林、函數、Date、RegExp、Map、Set、類別實例等)一律整批reject，不視為{}。
     * 3. 條件僅支援系列白名單: 欄位等值{欄:純量}(多欄為AND)、欄位運算子$eq $ne $gt $gte $lt $lte(值為純量)與
     *    $in $nin(值為純量陣列，各至多2000個元素)、文件層$and $or(值為條件物件之非空陣列，至多999項)。純量為字串、有限數字、布林、有效Date；
     *    null僅可用於欄位等值、$eq、$ne。白名單外之運算子($not $nor $regex $options $exists $where $expr $like $ilike等)、
     *    欄位層$and/$or、子查詢、函數值、Symbol鍵、undefined值、空的$nin/$and/$or、白名單外之欄名(須為model之屬性且符合^[\p{L}_][\p{L}\p{M}\p{N}_]*$)等
     *    一律整批reject，訊息為invalid find: 原因 at [路徑]。
     * 4. 值依欄位型別檢核，DATE欄之日期條件為浮動時間(牆上時間，見6.)；主鍵等值類條件由Jet判定命中，與selectByPk、del一致(見sgud/rule/rulebook_find.md之R-WL、R-FIND, sgud/rule/rulebook_pk.md之R-PK)；
     *    整個find內相異主鍵值總數亦至多2000(跨陣列合計)；主鍵之$ne:null與其他欄位相同，意為[非NULL](主鍵不會是NULL，故命中全部列)，可攜寫法亦可用於主鍵欄；
     *    主鍵之範圍運算子($gt $gte $lt $lte)與其他欄位相同依欄位型別比較: 界限為整數主鍵之2.5、或超過255字元之字串亦正確比較，與欄位型別不符者(如整數主鍵給'abc'、布林)reject。
     * 5. 語意差異(SQL式): $ne/$nin不命中NULL(三值邏輯)；字串比對不分大小寫(Jet)。需明確表達時可用可攜寫法:
     *    排除NULL為{$and:[{f:{$ne:null}},{f:{$ne:x}}]}，含NULL為{$or:[{f:null},{f:{$ne:x}}]}。
     * 6. DATE欄之日期條件以牆上時間(浮動時間)比較，與主機時區及夏令無關(Jet之DATETIME為無時區牆上時間)：無時區字串(yyyy-MM-ddTHH:mm:ss，T或單一空白分隔)直接取其牆上分量；
     *    Date、epoch與帶時區之ISO字串先得瞬間，再取其於主機時區之本地分量(new Date(2026,0,1)即2026-01-01 00:00:00)；純日期字串reject。
     *    負偏移時區主機(如America/Los_Angeles)含9999-12-31 23:59:59之[永不過期]哨兵列時，範圍條件與delAll亦正確(原已知限制LF8、LF4，第87項B4已解)。
     *    Jet回傳之DATE欄值於過濾前一律換算為同一浮動空間，無法換算者(如model宣告DATE而資料表欄實為任意文字)整批reject，訊息invalid data: date can not be converted to floating time at [row[索引].欄位名](不回顯值)；含不帶條件之select()亦然(全表與帶條件走同一路徑)，不帶條件之delAll()走DELETE FROM不經記憶體過濾故不受影響；條件值本身不合法者由cvFind先行拒收(invalid find)，先於資料列換算。
     * 7. 條件只可引用model宣告為Jet可對應欄型之欄: STRING、TEXT、CHAR、CITEXT、UUID(文字)，INTEGER、BIGINT、SMALLINT、MEDIUMINT、TINYINT(整數)，FLOAT、REAL、DOUBLE、DECIMAL、NUMBER(數值)，DATE、DATEONLY(日期時間)，BOOLEAN(是否)。
     *    引用其他欄型(TIME、ENUM、JSON、JSONB、BLOB、UUIDV1、UUIDV4、NOW、ARRAY、RANGE、GEOMETRY、GEOGRAPHY、HSTORE、INET、CIDR、MACADDR、TSVECTOR)之欄(任何運算子與值形式、含null、含巢狀$and/$or、屬性名或資料庫欄名皆算)者一律整批reject，
     *    訊息invalid find: column type <型別> is not supported at [find.欄名]，先於讀取全表與任何刪除，不回顯值(R-FLOAT-07)。Jet欄型沒有這些型別(TIME更無[僅時間]型別)，宣告必為誤宣告，記憶體過濾將以與Jet不同之方式比較(如文字欄分大小寫、日期時間欄依文字比較，delAll會多刪)；
     *    請把Jet之文字欄宣告為STRING/TEXT、整數欄INTEGER、浮點欄DOUBLE、DATETIME欄DATE(或DATEONLY)、是否欄BOOLEAN。不引用該欄者(含select()與delAll())不受影響。
     *    宣告為STRING.BINARY、CHAR.BINARY而於Jet為二進位之欄亦不可引用，訊息之型別為BLOB，於讀取全表後、過濾與刪除前reject。
     *
     * 註: 恆回傳陣列，無符合數據回傳空陣列而不回傳null
     * 註: 二進位欄之值為Buffer(見類別註解之R-BYTES)
     * 註: 條件之入口形狀檢核(白名單、純量型別、欄名文法、上限、異常結構)先於載入model、讀取與連線，未通過者不開啟資料庫檔、不送SQL，並以整批性錯誤reject(發出一次error事件，不發change事件)；
     * 通過形狀檢核但欄位名不在model或資料表、值與欄位型別不符者，於載入model並讀取全表之後才由轉譯層reject
     * 註: 本函數不得有副作用，故不創建資料表
     *
     * @memberOf WOrmMdb
     * @param {Object} [find={}] 輸入查詢條件物件(系列白名單，規則見上)，未給、undefined或{}回傳全部數據，非條件物件或白名單外運算子整批reject
     * @param {Object} [option={}] 輸入設定物件，預設為{}
     * @param {Object} [option.instance=null] 輸入實例instance物件，預設為null
     * @returns {Promise} 回傳Promise，resolve回傳數據陣列，reject回傳錯誤訊息
     */
    async function select(find, option) { //find、option為呼叫當下之快照(見snapFind、snapOpt)

        //instance, option讀取即拋錯者依原失敗通道處置(R-READABLE)
        let instance = null
        try {
            instance = getOpt(option, 'instance', null)
        }
        catch (err) {
            return rejectIn('select', err)
        }

        //isErr, res
        let isErr = false
        let res = null

        //si, inited為本次是否自行初始化(壞find不初始化, 故不得關閉他次呼叫所建之sequelize)
        let si = instance
        let inited = false

        try {

            //check, 條件之入口檢核為第一步, 先於初始化(匯入model)與讀取, 其後只用複本(R-WL-01)
            let fd = takeFind(find)

            //initAdodb
            if (instance === null) {
                inited = true
                si = await initAdodb()
            }

            //check, 連線或匯入models失敗影響本次操作之全部數據, 屬整批性錯誤
            if (si.err) {
                throw si.err
            }

            //findAll, 恆回傳陣列, 無符合數據為空陣列
            res = await findAll(si, fd, 'select')
            if (!isarr(res)) {
                res = []
            }

        }
        catch (err) {
            isErr = true
            res = outErr(err, si) //外來值經diag.err, 本套件之固定詞彙原樣(R-DIAG)
        }
        finally {

            //close, 關閉本次自行建立之實例(各實例自帶sequelize, 見R-LIFE)
            if (inited && si !== null) { //內部自動初始化得close(si為null代表初始化未完成, 無從關閉)
                await closeSi(si, 'select')
            }

        }

        //check
        if (isErr) {
            emitError('select', null, res)
            return Promise.reject(res)
        }

        return res
    }


    /**
     * 由主鍵查詢單筆數據，因由Jet依主鍵取值且僅回傳單筆，不需如select提取全部數據再過濾，故數據量大時效能較佳
     *
     * 註: 主鍵欄位取自opt.pk，預設為id，支援由呼叫端指定
     * 註: 主鍵未命中、主鍵值無效(未給、型別不符)或不可能存在(字串類主鍵超過255字元、含NUL或孤立代理)皆回傳null而不reject，
     * 含NUL或孤立代理者先於初始化即回傳null(不載入model、不送Jet，亦不命中U+FFFD之鄰近列)，
     * [命中]以Jet之判定為準，與insert、save、del一致
     * 註: Jet之字串等值不分大小寫、忽略尾端半形空白與全半形寬度等，故主鍵之命中判定亦同(見類別註解)
     * 註: 主鍵值無效含給了而非字串者(布林、物件、陣列、Date、BigInt、Symbol、String與Number包裝物件等，只收原始值，第557項)回傳null；
     * 讀取即拋錯之pk(已撤銷之Proxy、Symbol.toStringTag或get陷阱拋錯者，經wsemi之chkReadable判定)reject固定詞彙invalid pk: must be a readable value(發出一次error事件、data為null、不初始化)，不被當成無效主鍵而回null；
     * option不可讀者reject invalid option: must be a readable value，option.instance為拋錯之存取器者reject invalid option.instance: must be a readable value(同樣發出一次error事件、data為null，不轉出存取器拋出之文字)
     * 註: 二進位欄之值為Buffer(見類別註解之R-BYTES)
     * 註: 本函數不得有副作用，故不創建資料表
     *
     * @memberOf WOrmMdb
     * @param {String|Number} pk 輸入主鍵值，即數據內opt.pk欄位之值，字串類主鍵欄之有限數字以String(v)處置，數值類主鍵欄之標準數字字串轉為數字
     * @param {Object} [option={}] 輸入設定物件，預設為{}
     * @param {Object} [option.instance=null] 輸入實例instance物件，預設為null
     * @returns {Promise} 回傳Promise，resolve回傳數據物件，若無此主鍵或主鍵值無效則回傳null，reject回傳錯誤訊息
     */
    async function selectByPk(pk, option) { //pk、option為呼叫當下之快照(見snapPk、snapOpt)

        //check, 與型別無關之無效值(未給、空字串、NaN、±Infinity、非字串非數字、包裝物件)與不良構字串(含NUL或孤立代理, 帶why)視為查無數據, 不需初始化,
        //亦不送查詢以免無效值被轉為null而誤中其他數據, 或孤立代理經UTF-8轉換被改寫為U+FFFD而命中他筆;
        //pk為呼叫端給的值, 判為無效後以chkReadable分辨「不可讀」與「可讀而型別不符」(第557項, R-READABLE): 不可讀者(已撤銷之Proxy、get陷阱或Symbol.toStringTag拋錯者)
        //依原失敗通道發出一次error事件後reject固定詞彙invalid pk: must be a readable value, 不被當成無效主鍵而回null; 可讀而非字串者(數字以外之型別)維持回null; 探針置於判斷之後
        let r0 = normPk(pk.v, 'other')
        if (r0.kind === 'invalid' || r0.why !== undefined) {
            if (r0.kind === 'invalid' && !pk.isReadable) {
                return rejectIn('selectByPk', ownUnreadable('pk'))
            }
            return null
        }

        //instance, option讀取即拋錯者依原失敗通道處置(R-READABLE)
        let instance = null
        try {
            instance = getOpt(option, 'instance', null)
        }
        catch (err) {
            return rejectIn('selectByPk', err)
        }

        //isErr, res
        let isErr = false
        let res = null

        //si
        let si = instance
        if (instance === null) {
            si = await initAdodb()
        }

        try {

            //check
            if (si.err) {
                throw si.err
            }

            //normPk, 依主鍵欄型別正規化, 型別不符或不可能存在者視為查無而不送Jet
            let md = getMd(si)
            let r = normPk(pk.v, getMdPkType(md))
            if (r.kind === 'ok') {

                //query
                let { rows: rs } = await queryRows(si, md, getSelectByPk(opt.cl, opt.pk, r.v))

                //check, 判定基準與insert、save、del內對既有數據之認定一致
                let v = get(rs, 0, null)
                if (iseobj(v)) {
                    res = v
                }
                else {
                    //不存在主鍵, 回傳null
                    res = null
                }

            }
            else {
                res = null
            }

        }
        catch (err) {
            isErr = true
            res = outErr(err, si) //外來值經diag.err, 本套件之固定詞彙原樣(R-DIAG)
        }
        finally {

            //close, 關閉本次自行建立之實例(各實例自帶sequelize, 見R-LIFE)
            if (instance === null) { //內部自動初始化得close
                await closeSi(si, 'selectByPk')
            }

        }

        //check
        if (isErr) {
            emitError('selectByPk', null, res)
            return Promise.reject(res)
        }

        return res
    }


    /**
     * 查詢指定之主鍵何者已存在於資料表，供多筆insert於寫入前排除
     *
     * 註: 以批次IN取回存值並以快速鍵(kFast)對應，只會少判不會多判；少判者(快速鍵只涵蓋尾端空白與ASCII大小寫，
     * 且Jet對長字串之IN與=不等價，已實測255個é之主鍵IN不中而=命中)於撞鍵後由getExistPksExact逐筆以=語句交Jet判定
     * 註: 任一批查詢失敗或結果讀取不完整即reject，不得當成不存在
     *
     * @ignore
     * @param {Object} si 輸入實例物件
     * @param {Array} pkvs 輸入主鍵值陣列
     * @returns {Promise} 回傳Promise，resolve回傳已存在主鍵之快速鍵Set
     */
    async function getExistPks(si, pkvs) {

        //hs
        let hs = new Set()

        //check
        if (size(pkvs) === 0) {
            return hs
        }

        //cmds, 分批以免IN清單過長
        let cmds = map(chunk(pkvs, nPkPerIn), (vs) => {
            return {
                type: 'query',
                sql: getSelectByPks(opt.cl, opt.pk, vs),
            }
        })

        //run
        let r = await si.jet.run(cmds)
        if (!r.ok) {
            throw new Error(r.error)
        }

        //collect
        each(r.results, (rr) => {
            each(get(rr, 'rows', []), (v) => {
                hs.add(kFast(get(v, [opt.pk])))
            })
        })

        return hs
    }


    /**
     * 逐筆以=語句核對主鍵是否確實存在於資料表，由Jet判定等值
     *
     * 註: Jet之重複鍵錯誤碼3022涵蓋主鍵與其他唯一索引之衝突，兩者無從由錯誤碼區辨，
     * 故撞鍵者須另行核對；若該主鍵並不存在，即表示係撞及其他唯一索引，不得視為[已存在則跳過]
     * 註: 涵蓋快速鍵對應不到者(如全半形、平片假名、非ASCII大小寫之變體，或IN失效之長字串)，
     * 各筆於單次exe往返內送出; 每筆query各寫一個jsonl，成本約2ms，故不作為常態路徑
     *
     * @ignore
     * @param {Object} si 輸入實例物件
     * @param {Array} pkvs 輸入主鍵值陣列
     * @returns {Promise} 回傳Promise，resolve回傳與pkvs等長之是否存在布林陣列
     */
    async function getExistPksExact(si, pkvs) {

        //check
        if (size(pkvs) === 0) {
            return []
        }

        //run
        let r = await si.jet.run(map(pkvs, (v) => {
            return {
                type: 'query',
                sql: getSelectByPk(opt.cl, opt.pk, v),
                stopOnError: false,
            }
        }))

        //check, 任一筆查詢失敗即無從判定, 屬整批性錯誤
        if (!r.ok) {
            throw new Error(r.error)
        }

        return map(pkvs, (v, k) => {
            return size(get(r, ['results', k, 'rows'], [])) > 0
        })
    }


    /**
     * 插入單筆數據，以單一INSERT語句由主鍵之唯一約束完成檢查與寫入
     *
     * @ignore
     * @param {Object} si 輸入實例物件
     * @param {Array} cols 輸入資料表欄位名陣列
     * @param {Object} v 輸入已補齊並正規化主鍵之數據物件
     * @param {Function} wait 輸入他方鎖定時之等候函數
     * @returns {Promise} 回傳Promise，resolve回傳是否已插入布林值，主鍵已存在為false，其餘失敗reject
     */
    async function insertOne(si, cols, v, wait) {

        //run
        let r = await runLocked(si.jet.run, [{
            type: 'execute',
            sql: getInsert(opt.cl, cols, v),
            stopOnError: false,
        }], {}, wait)
        if (r.ok) {
            return true
        }

        //check, 重複鍵以外之錯誤
        if (get(r, ['results', 0, 'errorCode']) !== CODE_DUP_KEY) {
            throw new Error(r.error)
        }

        //check, 核對主鍵是否確實已存在, 不存在即撞及其他唯一索引, 不得靜默跳過
        let pkv = get(v, [opt.pk])
        let bs = await getExistPksExact(si, [pkv])
        if (!bs[0]) {
            throw new Error(r.error)
        }

        return false
    }


    /**
     * 找出同批數據內與較前者為同一主鍵之變體(全半形、假名等)，以一次啟動由Jet逐對判定等值，供多筆insert一次排除(R-INS-01)
     *
     * 註: 寬鬆鍵(kLoose)只用於縮小比較範圍，相等與否一律以Jet之=為準；寬鬆鍵不同而Jet視為相等者不在此找出，由撞鍵後逐筆排除，每筆另啟動2次
     * 註: 各筆只與較前者比較，令先出現者保留；其餘皆不需比較時不啟動執行檔
     *
     * @ignore
     * @param {Object} si 輸入實例物件
     * @param {Array} pkvs 輸入主鍵值陣列
     * @param {Array} ks 輸入待寫入之索引陣列，由小而大
     * @param {Integer} kDup 輸入已知須排除之索引，只作為比較對象
     * @returns {Promise} 回傳Promise，resolve回傳其餘須排除之索引陣列，判定失敗者reject
     */
    async function getSamePks(si, pkvs, ks, kDup) {

        //mg, 寬鬆鍵→較前者之索引; pairs, 各索引與其比較對象
        let mg = new Map()
        let pairs = []
        each(ks, (k) => {
            let g = kLoose(pkvs[k])
            let ps = mg.get(g) || []
            if (k !== kDup && size(ps) > 0) {
                pairs.push({ k, ps })
            }
            if (size(ps) < nPkPerEqual) {
                mg.set(g, [...ps, k])
            }
        })

        //check
        if (size(pairs) === 0) {
            return []
        }

        //run
        let r = await si.jet.run(map(pairs, (p) => {
            return {
                type: 'query',
                sql: getEquals(pkvs[p.k], map(p.ps, (k) => {
                    return pkvs[k]
                })),
            }
        }))
        if (!r.ok) {
            throw new Error(r.error)
        }

        return map(pairs.filter((p, i) => {
            return Object.values(r.results[i].rows[0]).includes(1)
        }), 'k')
    }


    /**
     * 於單一交易內插入多筆數據：全部寫入，或一筆都不寫入；只略過主鍵已存在者(R-INS-01)
     *
     * 註: 執行檔於交易模式下首錯即停並回滾，故先查出主鍵已存在者並排除，其餘於一個交易內寫入；
     * 查詢之後他方寫入同一主鍵、或主鍵為快速鍵辨識不出之變體(全半形等)者仍會撞鍵，此時資料庫已回滾，再查詢並排除後重做
     * 註: 主鍵是否相等以Jet為準：快速鍵(kFast)相同者必為同一主鍵，其餘於撞鍵後以=語句查詢；
     * 交易內之查詢看得到同批先插入之列，故同批內之變體於該筆插入之前查詢即可得知；第一次得知同批有變體時，以getSamePks一次找出其餘變體，令寬鬆鍵涵蓋者之啟動次數不隨變體筆數成長
     * 註: 重複鍵之錯誤碼不分主鍵與其他唯一索引；撞鍵者之主鍵於交易內與回滾後皆查無，即為撞及其他唯一索引，整批reject
     * 註: 每次再試須至少排除一筆，否則計入連續未排除之次數；達nTryInsert次即以Jet之錯誤reject。他方鎖定之等候與重做由runLocked處置，不計入該次數
     * 註: 交易內之查詢只於失敗時讀取其結果，交易成功後不再讀取任何檔案，故不會於已寫入後reject
     *
     * @ignore
     * @param {Object} si 輸入實例物件
     * @param {Array} cols 輸入資料表欄位名陣列
     * @param {Array} data 輸入已補齊並正規化主鍵之數據陣列
     * @param {Function} wait 輸入他方鎖定時之等候函數
     * @returns {Promise} 回傳Promise，resolve回傳與data等長之是否已插入布林陣列，任一筆因主鍵已存在以外之原因失敗時reject且資料庫不變
     */
    async function insertRows(si, cols, data, wait) {

        //sqls, 先對全部筆數產生語句, 令產生過程之錯誤不因該筆其後被略過而被隱藏
        let sqls = map(data, (v) => {
            return getInsert(opt.cl, cols, v)
        })

        //pkvs
        let pkvs = map(data, (v) => {
            return get(v, [opt.pk])
        })

        //bInss, 逐筆是否已插入, 與輸入等長且保序
        let bInss = map(data, () => {
            return false
        })

        //ks, 待寫入之索引, 同批主鍵重複者只留第一筆
        let hs = new Set()
        let ks = []
        each(pkvs, (pkv, k) => {
            let f = kFast(pkv)
            if (!hs.has(f)) {
                hs.add(f)
                ks.push(k)
            }
        })

        //kDup, errOther, 前次撞鍵之索引, 與其於交易內查無該主鍵時之錯誤文字
        let kDup = null
        let errOther = null

        //kProbe, 自此索引起於插入前先查詢主鍵, 供辨識同批內之變體
        let kProbe = null

        //isPaired, 是否已找過同批內之變體(每次操作至多一次)
        let isPaired = false

        //nExact, 自撞鍵者起以=語句核對之筆數
        let nExact = nPkPerExact

        //nFail, 連續未排除任何一筆之失敗次數; nLast, 前次嘗試之筆數
        let nFail = 0
        let nLast = size(ks)

        while (true) {

            //排除主鍵已存在者
            let hsExist = await getExistPks(si, map(ks, (k) => {
                return pkvs[k]
            }))
            ks = ks.filter((k) => {
                return !hsExist.has(kFast(pkvs[k]))
            })

            //撞鍵者仍未排除時, 自該筆起以=語句交Jet核對
            if (ks.includes(kDup)) {
                let i = ks.indexOf(kDup)
                let cs = ks.slice(i, i + nExact)
                let bs = await getExistPksExact(si, map(cs, (k) => {
                    return pkvs[k]
                }))
                let hsDel = new Set(cs.filter((k, j) => {
                    return bs[j]
                }))
                ks = ks.filter((k) => {
                    return !hsDel.has(k)
                })
                nExact = hsDel.size > 0 ? nExact * 2 : nPkPerExact
            }

            //撞鍵者之主鍵於資料表內不存在: 交易內亦已查無者為撞及其他唯一索引, 尚未於交易內查詢者自該筆起查詢
            if (ks.includes(kDup)) {
                if (errOther !== null) {
                    throw new Error(errOther)
                }
                kProbe = kProbe === null ? kDup : Math.min(kProbe, kDup)
            }

            //check, 全數已存在
            if (size(ks) === 0) {
                return bInss
            }

            //nFail, nLast
            if (size(ks) < nLast) {
                nFail = 0
            }
            nLast = size(ks)

            //cmds, owns, 各指令與其所屬之索引
            let cmds = []
            let owns = []
            each(ks, (k) => {
                if (kProbe !== null && k >= kProbe) {
                    cmds.push({ type: 'query', sql: getSelectByPk(opt.cl, opt.pk, pkvs[k]) })
                    owns.push(k)
                }
                cmds.push({ type: 'execute', sql: sqls[k] })
                owns.push(k)
            })

            //run, 以交易包覆令失敗時回滾而不寫入任何一筆; 交易內之查詢只於失敗時才讀取結果
            let r = await runLocked(si.jet.run, cmds, { useTransaction: true, rowsOnError: true }, wait)
            if (r.ok) {
                each(ks, (k) => {
                    bInss[k] = true
                })
                return bInss
            }

            //rr, 首錯即停故末筆結果即失敗者
            let j = size(r.results) - 1
            let rr = get(r, ['results', j], null)

            //check, 只有確知已回滾之撞鍵可再試, 其餘(型別錯誤、開啟失敗、提交失敗、他方鎖定逾等候上限等)整批reject
            let ec = r.rolledBack === true && rr !== null && !rr.ok ? rr.errorCode : null
            if (ec !== CODE_DUP_KEY) {
                throw new Error(r.error)
            }

            //check, 連續未排除任何一筆之次數上限
            nFail++
            if (nFail >= nTryInsert) {
                throw new Error(r.error)
            }

            //撞鍵, 該筆插入之前已查詢主鍵者: 查得即為主鍵已存在(同批先插入者, 或他方已寫入者)而排除, 並一次找出同批內其餘變體
            kDup = owns[j]
            errOther = null
            if (j > 0 && owns[j - 1] === kDup) {
                if (size(get(r, ['results', j - 1, 'rows'], [])) > 0) {
                    let hsDel = new Set([kDup, ...isPaired ? [] : await getSamePks(si, pkvs, ks, kDup)])
                    isPaired = true
                    ks = ks.filter((k) => {
                        return !hsDel.has(k)
                    })
                    kDup = null
                }
                else {
                    errOther = r.error
                }
            }

        }
    }


    /**
     * 插入數據，僅於主鍵不存在時寫入，已存在者跳過且不覆寫；多筆時全有全無：只略過主鍵已存在者，任一筆因其他原因失敗即整批reject且不寫入任何一筆
     *
     * 單筆由Jet於主鍵之唯一約束上原子完成[檢查主鍵不存在]與[寫入]；多筆先查出主鍵已存在者並排除，其餘於單一交易內寫入，他方同時寫入同一主鍵者由唯一約束擋下後重新查詢並排除，
     * 故併發時同一主鍵僅有一次成功
     *
     * 註: n為輸入筆數即本次嘗試插入之基準，nInserted為實際插入筆數，全數已存在而nInserted為0屬正常結果
     * 註: 同批含重複主鍵時僅首筆計入nInserted，其餘視為已存在；重複之判定以Jet為準(含大小寫、尾端空白、全半形等變體)
     * 註: opt.autoGenPk為true(預設)時未帶有效主鍵者自動產生，為false時未帶有效主鍵即reject且同批皆不寫入
     * 註: 主鍵值依主鍵欄型別正規化(見類別註解)；型別不符或不可能存在之主鍵於任何寫入之前整批reject
     * 註: 字串良構檢核(見類別註解)：主鍵含NUL或孤立代理、資料之鍵名與字串值含孤立代理者，於初始化(匯入model)之前即整批reject，不寫任何一筆，
     * 訊息為invalid id: 原因 at [data[索引].主鍵欄]或invalid data: 原因 at [路徑](不回顯值)，不隨opt.autoGenPk改變(孤立代理主鍵不會被自動產生之主鍵取代)
     * 註: 主鍵給了而非字串或有限數字(見類別註解之R-PKGIVEN，第557項)：同樣於初始化之前整批reject，訊息invalid id: not a string or finite number at [data[索引].主鍵欄]，不得換成自動產生之主鍵，不隨opt.autoGenPk改變；
     * 讀取即拋錯之data(見類別註解之R-READABLE)與option：發出一次error事件(data為null)後reject固定詞彙invalid data: must be a readable value、invalid option: must be a readable value，資料庫不變
     * 註: 列之主鍵欄為繼承或自有不可列舉者視為未帶(第569項，見類別註解之R-PKOWN-01)：依autoGenPk補新主鍵或整批reject，不以繼承值寫入、不因繼承值而跳過同值之列
     * 註: 批次中有不是物件之元素者整批reject，訊息invalid data[索引]: must be an object(見類別註解之R-ROWSHAPE-01)
     * 註: 值能否存入之檢核見類別註解之R-BYTES與R-VALFORM，任一筆不可存入即整批reject，不寫入任何一筆；大型值於送出前皆存於記憶體，宜分批
     * 註: 撞鍵者之核對以Jet為準：先以快速鍵對應，對不上者以=語句查詢，仍不存在即撞及其他唯一索引而整批reject
     * 註: 任一筆因其他唯一索引、型別等原因失敗時整批reject，多筆者以交易回滾，資料庫與呼叫前相同；主鍵已存在而被略過之筆不送Jet，其他欄位之型別不再由Jet檢查；
     * 多筆時先以主鍵查詢，故model之主鍵型別須與資料表之欄型一致，不一致者以Jet之型別不符錯誤reject
     * 註: 遇他方鎖定者等候後重做(見類別註解)，至opt.queryTimeoutMs仍未解除則以Jet之錯誤reject，不寫入任何一筆；撞鍵後之再試另計，連續5次未能排除任何一筆即reject
     * 註: 多筆而無衝突時啟動執行檔2次(查詢主鍵、寫入各1次)，單筆而主鍵不存在者為1次、已存在者為2次(撞鍵後查詢確認)；同批內含快速鍵辨識不出之主鍵變體者，常見之寫法(全半形、平片假名、非ASCII大小寫、連字、增補平面字元與Jet忽略之字元)合計至多約8次，不隨變體筆數成長；
     * 其他由Jet視為同一主鍵之寫法(重複記號如長音、Jet以同一權重排序之不同中文字與諺文音節等)每筆變體另加2次，結果不變；
     * 多筆之寫入期間交易持有鎖定，其他行程同時寫入同一檔者須等待，故筆數極多時宜由呼叫端分批
     * 註: option.returnList為true時改回傳與輸入等長且保序之逐筆陣列[{n,nInserted,ok}]，
     * 供呼叫端得知[是哪幾筆]為新資料而非僅[有幾筆]；逐筆元素之n與ok恆為1，
     * 因insert之任何錯誤皆屬整批性錯誤而reject，故不出現ok為0與err。
     * 回傳形式之切換為靜態，僅由本選項之取值決定，不因數據內容或執行結果而變
     *
     * @memberOf WOrmMdb
     * @param {Object|Array} data 輸入數據物件或陣列
     * @param {Object} [option={}] 輸入設定物件，預設為{}
     * @param {Object} [option.instance=null] 輸入實例instance物件，預設為null
     * @param {Boolean} [option.returnList=false] 輸入是否改回傳與輸入等長之逐筆結果陣列，預設為false
     * @returns {Promise} 回傳Promise，resolve回傳插入結果{n,nInserted,ok}，或於option.returnList為true時回傳[{n,nInserted,ok}]，reject回傳錯誤訊息
     */
    async function insert(data, option) { //data、option為呼叫當下之快照(見snapData、snapOpt)

        //returnList, instance, 不論有無數據皆先讀取; option讀取即拋錯者(option不可讀或成員為存取器而拋錯)依原失敗通道處置(R-READABLE): 發出一次error事件後reject, 不初始化
        let returnList = false
        let instance = null
        try {
            returnList = getOpt(option, 'returnList', false) === true
            instance = getOpt(option, 'instance', null)
        }
        catch (err) {
            return rejectIn('insert', err)
        }

        //check, data恆為列陣列(呼叫當下之快照, 見snapData), 其後檢核與寫入皆只使用此份; 長度為0者為無數據
        if (size(data) === 0) {
            if (returnList) {
                return []
            }
            return {
                n: 0,
                nInserted: 0,
                ok: 1,
            }
        }

        //chkRows、chkWf, 各元素皆須為物件, 與主鍵(含NUL或孤立代理、給了而非字串)、資料(孤立代理)之良構預檢, 須先於初始化(匯入model)與任何寫入, 任一筆不合格即整批reject, 以索引最小者為準
        let msg = null
        try {
            msg = chkRows(data) ?? firstWf(chkWf(data, true))
        }
        catch (err) {
            //走訪時呼叫端數據之存取器或Proxy陷阱拋出(外來值)
            let e = outErr(err)
            emitError('insert', data, e)
            return Promise.reject(e)
        }
        if (msg !== null) {
            let err = ownErr(msg)
            emitError('insert', data, err)
            return Promise.reject(err)
        }

        //isErr, res
        let isErr = false
        let res = null

        //si
        let si = instance
        if (instance === null) {
            si = await initAdodb()
        }

        try {

            //check
            if (si.err) {
                throw si.err
            }

            //md, cols
            let md = getMd(si)
            let cols = getCols(md)

            //procPk, 須於任何寫入之前一次完成, 令autoGenPk為false、主鍵型別不符或不可能存在而拋錯時同批之有效筆數亦不會被寫入
            data = map(data, (v, k) => {
                return procPk(md, v, k, 'insert').v
            })

            //chkBytes, 各筆之值能否存入之整批預檢, 以索引最小者為準(R-BYTES、R-VALFORM)
            let { msgs, toRows } = await chkBytes(si, md, cols, data, true)
            let msgBytes = firstWf(msgs)
            if (msgBytes !== null) {
                throw ownErr(msgBytes)
            }

            //chkDates, 日期值之整批預檢與正規化, 同樣須於任何寫入之前一次完成(R-DATE-02)
            chkDates(md, cols, data)

            //rows, 供寫入之列
            let rows = toRows()

            //nAll, n之基準為輸入筆數
            let nAll = size(data)

            //bInss, 逐筆是否已插入, 與輸入等長且保序; 單筆只送一個語句, 多筆於單一交易內全有全無(R-INS-01)
            let wait = genLockWait(opt.queryTimeoutMs)
            let bInss = nAll === 1 ? [await insertOne(si, cols, rows[0], wait)] : await insertRows(si, cols, rows, wait)

            //res, 全數已存在而nInserted為0屬正常結果, 不視為錯誤
            if (returnList) {
                //逐筆結果, 逐筆元素之n與ok恆為1, 資訊由nInserted承載
                res = map(bInss, (b) => {
                    return {
                        n: 1,
                        nInserted: b ? 1 : 0,
                        ok: 1,
                    }
                })
            }
            else {
                res = {
                    n: nAll,
                    nInserted: size(bInss.filter((b) => {
                        return b
                    })),
                    ok: 1,
                }
            }

        }
        catch (err) {
            isErr = true
            res = outErr(err, si) //外來值經diag.err, 本套件之固定詞彙原樣(R-DIAG)
        }
        finally {

            //close, 關閉本次自行建立之實例(各實例自帶sequelize, 見R-LIFE)
            if (instance === null) { //內部自動初始化得close
                await closeSi(si, 'insert')
            }

        }

        //check
        if (isErr) {
            emitError('insert', data, res)
            return Promise.reject(res)
        }

        //emit, 須於結果定案後發出
        emitChange('insert', data, res)

        return res
    }


    /**
     * 批次插入數據，全批視為一個單位：全部插入成功，或一筆都不寫入
     *
     * 本函數非insert之加速版，兩者衝突政策不同：insert於主鍵已存在時跳過該筆且整批ok為1，
     * 本函數則整批reject且不寫入任何一筆，同批含重複主鍵者亦視為衝突。
     * 確無衝突時兩者之可觀察結果完全相同，差異僅於有衝突時顯現。
     *
     * 註: n為輸入筆數即本次嘗試插入之基準；nInserted於成功時恆等於n，雖無額外資訊仍保留，
     * 令呼叫端得與insert共用同一段結果處理程式碼
     * 註: 不提供逐筆結果，故不出現ok為0與err；需要逐筆處置者改用insert
     * 註: opt.autoGenPk為true(預設)時未帶有效主鍵者自動產生，為false時未帶有效主鍵即reject且同批皆不寫入
     * 註: 主鍵值依主鍵欄型別正規化(見類別註解)；型別不符或不可能存在之主鍵於任何寫入之前整批reject
     * 註: 字串良構檢核(見類別註解)：主鍵含NUL或孤立代理、資料之鍵名與字串值含孤立代理者，於初始化(匯入model)之前即整批reject，不寫任何一筆，
     * 訊息為invalid id: 原因 at [data[索引].主鍵欄]或invalid data: 原因 at [路徑](不回顯值)，不隨opt.autoGenPk改變
     * 註: 主鍵給了而非字串或有限數字(見類別註解之R-PKGIVEN，第557項)：同樣於初始化之前整批reject，訊息invalid id: not a string or finite number at [data[索引].主鍵欄]，不得換成自動產生之主鍵；
     * 讀取即拋錯之data與option(見類別註解之R-READABLE)：發出一次error事件(data為null)後reject固定詞彙，資料庫不變
     * 註: 列之主鍵欄為繼承或自有不可列舉者視為未帶(第569項，見類別註解之R-PKOWN-01)：依autoGenPk補新主鍵或整批reject，不以繼承值寫入、不因繼承值撞鍵
     * 註: 批次中有不是物件之元素者整批reject，訊息invalid data[索引]: must be an object(見類別註解之R-ROWSHAPE-01)
     * 註: 值能否存入之檢核見類別註解之R-BYTES與R-VALFORM，任一筆不可存入即整批reject，不寫入任何一筆；大型值於送出前皆存於記憶體，宜分批
     * 註: [全有全無]以Jet之交易(OleDbTransaction)包覆全部插入語句達成，任一筆失敗即回滾，
     * 故reject之後資料庫狀態與呼叫前相同，無須補償動作；同批含重複主鍵者亦於交易內被偵測為衝突；結果不明者(逾時、結果檔讀不到，見類別註解)除外
     * 註: 遇他方鎖定者等候後整批重做(見類別註解)，至opt.queryTimeoutMs仍未解除則以Jet之錯誤reject，不寫入任何一筆
     *
     * @memberOf WOrmMdb
     * @param {Object|Array} data 輸入數據物件或陣列
     * @param {Object} [option={}] 輸入設定物件，預設為{}
     * @param {Object} [option.instance=null] 輸入實例instance物件，預設為null
     * @returns {Promise} 回傳Promise，resolve回傳插入結果{n,nInserted,ok}，reject回傳錯誤訊息
     */
    async function insertBulk(data, option) { //data、option為呼叫當下之快照(見snapData、snapOpt)

        //instance, 不論有無數據皆先讀取; option讀取即拋錯者依原失敗通道處置(R-READABLE)
        let instance = null
        try {
            instance = getOpt(option, 'instance', null)
        }
        catch (err) {
            return rejectIn('insertBulk', err)
        }

        //check, data恆為列陣列(呼叫當下之快照, 見snapData), 其後檢核與寫入皆只使用此份; 長度為0者為無數據
        if (size(data) === 0) {
            return {
                n: 0,
                nInserted: 0,
                ok: 1,
            }
        }

        //chkRows、chkWf, 各元素皆須為物件, 與主鍵(含NUL或孤立代理、給了而非字串)、資料(孤立代理)之良構預檢, 須先於初始化(匯入model)與任何寫入, 任一筆不合格即整批reject, 以索引最小者為準
        let msg = null
        try {
            msg = chkRows(data) ?? firstWf(chkWf(data, true))
        }
        catch (err) {
            //走訪時呼叫端數據之存取器或Proxy陷阱拋出(外來值)
            let e = outErr(err)
            emitError('insertBulk', data, e)
            return Promise.reject(e)
        }
        if (msg !== null) {
            let err = ownErr(msg)
            emitError('insertBulk', data, err)
            return Promise.reject(err)
        }

        //isErr, res
        let isErr = false
        let res = null

        //si
        let si = instance
        if (instance === null) {
            si = await initAdodb()
        }

        try {

            //check
            if (si.err) {
                throw si.err
            }

            //md, cols
            let md = getMd(si)
            let cols = getCols(md)

            //procPk, 須於任何寫入之前一次完成, 令autoGenPk為false、主鍵型別不符或不可能存在而拋錯時同批皆不會被寫入
            data = map(data, (v, k) => {
                return procPk(md, v, k, 'insertBulk').v
            })

            //chkBytes, 各筆之值能否存入之整批預檢, 以索引最小者為準(R-BYTES、R-VALFORM)
            let { msgs, toRows } = await chkBytes(si, md, cols, data, true)
            let msgBytes = firstWf(msgs)
            if (msgBytes !== null) {
                throw ownErr(msgBytes)
            }

            //chkDates, 日期值之整批預檢與正規化, 同樣須於任何寫入之前一次完成(R-DATE-02)
            chkDates(md, cols, data)

            //nAll, n之基準為輸入筆數
            let nAll = size(data)

            //cmds, 未加任何跳過選項, 故任一筆撞鍵即整批失敗, 同批重複主鍵亦於此被偵測為衝突
            let cmds = map(toRows(), (v) => {
                return {
                    type: 'execute',
                    sql: getInsert(opt.cl, cols, v),
                }
            })

            //run, 以交易包覆令失敗時回滾而不寫入任何一筆
            let r = await runLocked(si.jet.run, cmds, { useTransaction: true }, genLockWait(opt.queryTimeoutMs))

            //check
            if (!r.ok) {
                throw new Error(r.error)
            }

            //res, 全有全無故成功時nInserted恆等於n
            res = {
                n: nAll,
                nInserted: nAll,
                ok: 1,
            }

        }
        catch (err) {
            isErr = true
            res = outErr(err, si) //外來值經diag.err, 本套件之固定詞彙原樣(R-DIAG)
        }
        finally {

            //close, 關閉本次自行建立之實例(各實例自帶sequelize, 見R-LIFE)
            if (instance === null) { //內部自動初始化得close
                await closeSi(si, 'insertBulk')
            }

        }

        //check
        if (isErr) {
            emitError('insertBulk', data, res)
            return Promise.reject(res)
        }

        //emit, 須於結果定案後發出
        emitChange('insertBulk', data, res)

        return res
    }


    /**
     * 儲存數據，以主鍵為準更新既有數據，未給之欄位保留；主鍵不存在且option.autoInsert為true(預設)時改為插入
     *
     * 採條件寫入配合衝突偵測與重試: 每次寫入本身為單一條件式原子語句——插入由主鍵之唯一約束判定、
     * 更新由WHERE主鍵之比對判定，皆非由預讀值決定其成敗；預讀僅用於選擇發出哪一條語句，
     * 選錯不會產生錯誤結果，只會被偵測並重試(插入撞既有主鍵、更新未命中任何列)，故縱使預讀值已過期，
     * 最終結果仍與該次操作單獨執行時相同。
     *
     * 註: 回傳陣列恆與輸入等長，輸入單一物件亦回傳長度1之陣列
     * 註: n為主鍵命中筆數，值為0或1，命中(不論內容有無變更)或經插入而產生皆為1；nInserted與nModified恆同時出現
     * 註: [內容相同]之判定基準為將待寫入物件合併進現值後與現值相同，非待寫入物件與現值全等，
     * 故只給部份欄位且該些欄位值皆與現值相同時，合併結果等於現值，nModified為0且不送UPDATE；值為undefined之欄視為未給，不寫入亦不納入比較。
     * 合併取淺層以與Jet整欄取代之寫入行為一致，令nModified忠實反映資料庫端是否真的寫入
     * 註: 不以UPDATE之影響列數決定nModified，因Jet之影響列數為[符合WHERE之列數]而非[內容真的有變之列數]
     * (已實測: 將欄位設為與現值相同之值仍回報影響1列)
     * 註: 本筆失敗不中斷整批，該筆以ok為0並附err回報；執行檔整批失敗而沒有任何逐筆結果者整批reject(見類別註解)
     * 註: 遇他方鎖定之各筆等候後重做(見類別註解)，其餘筆之結果不變，各回合合計至opt.queryTimeoutMs仍未解除者該筆ok為0並附Jet之錯誤
     * 註: 同批內主鍵相同(含大小寫、尾端空白、全半形等變體)之各筆依輸入順序寫入，較前者遇他方鎖定時其後者隨之等候，故最終內容與各筆結果同未遇鎖定時；
     * 各筆是否須寫入依寫入前預讀之內容判定，惟同批內較前之同鍵者將寫入時，其後者一律寫入(nModified為1)，故最終內容恆以最後一筆為準
     * 註: 每筆所需時間為insertBulk之20倍以上，筆數多時宜分批呼叫或加大opt.queryTimeoutMs，逾時者整批reject而結果不明(見類別註解)
     * 註: opt.autoGenPk為true(預設)時未帶有效主鍵者自動產生，為false時未帶有效主鍵即reject且同批皆不寫入
     * 註: 主鍵值依主鍵欄型別正規化(見類別註解)；型別不符者於任何寫入之前整批reject(比照w-orm-postgresql)；
     * 不可能存在之主鍵(字串類主鍵超過255字元)視為不存在且不送Jet，
     * autoInsert為true時因無法寫入而該筆ok為0並附err，為false時n為0
     * 註: 字串良構檢核(見類別註解)：主鍵含NUL或孤立代理、資料之鍵名與字串值含孤立代理者，該筆ok為0並附err(autoInsert為false者亦然，原為靜默n為0)，
     * 同批其餘筆照常處理，不連線亦不進入其後之主鍵正規化與日期預檢；err為invalid id: 原因 at [data[索引].主鍵欄]或invalid data: 原因 at [路徑](不回顯值)，
     * 該類檢核先於初始化(匯入model)，故全數不合格時不載入model、不開啟資料庫檔
     * 註: 主鍵給了而非字串或有限數字(見類別註解之R-PKGIVEN，第557項)者同走此逐筆通道：該筆ok為0並附err(invalid id: not a string or finite number at [data[索引].主鍵欄]，不回顯值)，不得換成自動產生之主鍵寫入，
     * 不隨opt.autoGenPk與option.autoInsert改變；讀取即拋錯之data與option(見類別註解之R-READABLE)：發出一次error事件(data為null)後reject固定詞彙，資料庫不變
     * 註: 列之主鍵欄為繼承或自有不可列舉者視為未帶(第569項，見類別註解之R-PKOWN-01)：依autoGenPk補新主鍵或整批reject，不以繼承值更新或覆寫庫內同值之列
     * 註: 批次中有不是物件之元素者整批reject而不降為該筆失敗，訊息invalid data[索引]: must be an object(見類別註解之R-ROWSHAPE-01)
     * 註: 值能否存入之檢核見類別註解之R-BYTES與R-VALFORM，不可存入者(autoInsert為false者亦然)該筆ok為0並附err，同批其餘筆照常；二進位欄以位元組比較[內容相同]
     * 註: 各回合之預讀與寫入皆整批送出，故N筆數據於無衝突時僅需2次呼叫exe而非2N次；宣告為二進位之欄有給值時另加1次以查詢其於Jet之欄型
     *
     * @memberOf WOrmMdb
     * @param {Object|Array} data 輸入數據物件或陣列
     * @param {Object} [option={}] 輸入設定物件，預設為{}
     * @param {Object} [option.instance=null] 輸入實例instance物件，預設為null
     * @param {Boolean} [option.autoInsert=true] 輸入是否於儲存時發現原本無數據，則自動改以插入處理，預設為true，非布林值視為未給而用預設
     * @returns {Promise} 回傳Promise，resolve回傳與輸入等長之儲存結果陣列[{n,nInserted,nModified,ok}]，reject回傳錯誤訊息
     */
    async function save(data, option) { //data、option為呼叫當下之快照(見snapData、snapOpt)

        //instance, autoInsert, 不論有無數據皆先讀取; option讀取即拋錯者依原失敗通道處置(R-READABLE)
        let instance = null
        let autoInsert = true
        try {
            instance = getOpt(option, 'instance', null)
            autoInsert = getOpt(option, 'autoInsert', true)
            if (!isbol(autoInsert)) {
                autoInsert = true //非布林值(null、0、''等)視為未給而用預設(同w-orm-reladb)
            }
        }
        catch (err) {
            return rejectIn('save', err)
        }

        //check, data恆為列陣列(呼叫當下之快照, 見snapData), 其後檢核與寫入皆只使用此份; 長度為0者為無數據
        if (size(data) === 0) {
            return []
        }

        //check, 批次中有不是物件之元素者整批reject, 不降為該筆失敗(R-ROWSHAPE-01)
        let msgRows = chkRows(data)
        if (msgRows !== null) {
            let err = ownErr(msgRows)
            emitError('save', data, err)
            return Promise.reject(err)
        }

        //nTry, 預測錯誤時重試, 給予有限次數令其收斂
        let nTry = 3

        //isErr, res
        let isErr = false
        let res = null

        //inserteds, 供結果定案後發出insert事件用
        let inserteds = []

        //chkWf, 主鍵(含NUL或孤立代理)與資料(孤立代理)之良構預檢, 須先於初始化(匯入model)、讀取與寫入;
        //不合格者(含autoInsert為false者)該筆ok為0並附err, 不中斷同批其餘筆, 亦不進入其後之procPk、chkDates與寫入
        let msgs = null
        try {
            msgs = chkWf(data, true)
        }
        catch (err) {
            //走訪時呼叫端數據之存取器或Proxy陷阱拋出(外來值)
            let e = outErr(err)
            emitError('save', data, e)
            return Promise.reject(e)
        }

        //rests, 逐筆結果, 未定案者為null
        let rests = map(msgs, (m) => {
            if (m === null) {
                return null
            }
            return {
                n: 1,
                nInserted: 0,
                nModified: 0,
                ok: 0,
                err: m,
            }
        })

        //nPend, 預檢後尚待處理之筆數, 為0則無需初始化與連線
        let nPend = size(rests.filter((v) => {
            return v === null
        }))

        //si
        let si = instance
        if (instance === null && nPend > 0) {
            si = await initAdodb()
        }

        try {

            //check, 全數於預檢即已定案
            if (nPend > 0) {

                //check
                if (si.err) {
                    throw si.err
                }

                //md, cols
                let md = getMd(si)
                let cols = getCols(md)

                //procPk, 須於任何寫入之前一次完成, 令autoGenPk為false或主鍵型別不符而拋錯時同批之有效筆數亦不會被寫入; 預檢不合格者略過
                let cannots = []
                data = map(data, (v, k) => {
                    if (rests[k] !== null) {
                        return v
                    }
                    let r = procPk(md, v, k, 'save')
                    if (r.cannot) {
                        cannots.push(k)
                    }
                    return r.v
                })

                //getPends, 取尚未定案之各筆, 已定案者以空物件占位(索引不變)
                let getPends = () => {
                    return map(data, (v, k) => {
                        return rests[k] === null ? v : {}
                    })
                }

                //chkBytes, 各筆之值能否存入之預檢, 不可存入者(含autoInsert為false者)該筆ok為0並附err, 不中斷同批其餘筆(R-BYTES、R-VALFORM)
                let { msgs: msgsBytes, bins, toRows } = await chkBytes(si, md, cols, getPends(), false)
                each(msgsBytes, (m, k) => {
                    if (m !== null) {
                        rests[k] = {
                            n: 1,
                            nInserted: 0,
                            nModified: 0,
                            ok: 0,
                            err: m,
                        }
                    }
                })

                //chkDates, 日期值之整批預檢與正規化, 含autoInsert為false與不會寫入者, 越界即整批reject而不降為該筆ok為0(R-DATE-02); 預檢不合格者以空物件占位(索引不變)略過
                chkDates(md, cols, getPends())

                //rows, 供比對與寫入之列
                let rows = toRows()

                //check, 不可能存在之主鍵視為不存在且不送Jet: autoInsert為true時因無法寫入而該筆失敗, 為false時為未命中
                each(cannots, (k) => {
                    if (rests[k] !== null) {
                        return
                    }
                    if (autoInsert) {
                        rests[k] = {
                            n: 1,
                            nInserted: 0,
                            nModified: 0,
                            ok: 0,
                            err: `can not save data[${k}].${opt.pk}, ${opt.pk} exceeds 255 characters`,
                        }
                    }
                    else {
                        rests[k] = {
                            n: 0,
                            nInserted: 0,
                            nModified: 0,
                            ok: 1,
                        }
                    }
                })

                //pends, 待處理之索引
                let pends = []
                each(rests, (v, k) => {
                    if (v === null) {
                        pends.push(k)
                    }
                })

                //wait, 他方鎖定時之等候, 各回合之寫入共用同一累計時間
                let wait = genLockWait(opt.queryTimeoutMs)

                for (let iTry = 0; iTry < nTry && size(pends) > 0; iTry++) {

                    //預讀, 供判斷內容是否相同之快速路徑, 其結果不用於決定寫入內容
                    let cmdsRead = map(pends, (i) => {
                        return {
                            type: 'query',
                            sql: getSelectByPk(opt.cl, opt.pk, get(data, [i, opt.pk])),
                            stopOnError: false,
                        }
                    })
                    let rRead = await si.jet.run(cmdsRead)

                    //check, 連線開啟重試耗盡或執行檔整批失敗, 影響本次操作之全部數據, 屬整批性錯誤而非逐筆失敗(T4)
                    if (isBatchFailed(rRead)) {
                        throw new Error(rRead.error)
                    }

                    //writes, 由預讀結果選擇發出哪一條語句; hsWrite, 其主鍵之比對鍵, 已在其內者之現值將被較前者改變, 不得再以預讀內容判定是否相同
                    let writes = []
                    let hsWrite = new Set()
                    let addWrite = (w, key) => {
                        hsWrite.add(key)
                        writes.push({ ...w, key })
                    }
                    each(pends, (i, j) => {
                        let v = rows[i]
                        let rr = get(rRead, ['results', j], null)

                        //check, 預讀失敗視為本筆失敗, 不中斷整批
                        if (!rr || !rr.ok) {
                            rests[i] = {
                                n: 1,
                                nInserted: 0,
                                nModified: 0,
                                ok: 0,
                                err: getJetErrMsg(rr, 'can not read data'), //Jet之錯誤文字(外來值)建立時即遮(R-DIAG)
                            }
                            return
                        }

                        //_v, 現值
                        let _v = get(rr, ['rows', 0], null)

                        //key, 同批內是否為同一主鍵之比對鍵: 主鍵存在者取資料庫內該列之主鍵值, 令Jet視為同一列之各種寫法皆得同一鍵, 不倚賴寬鬆鍵之涵蓋範圍
                        let key = kLoose(get(iseobj(_v) ? _v : v, [opt.pk]))

                        if (iseobj(_v)) {
                            //主鍵存在

                            //cvReadBins, 二進位欄以位元組比較
                            cvReadBins([_v], bins)

                            //check, 各待更新欄(同UPDATE之SET所取者: 不含主鍵欄與值為undefined者)皆與現值相同者不寫入(R-SAVESAME-01), 沒有待更新欄者亦同
                            let sets = getSets(cols, v, opt.pk)
                            let isSame = size(sets) === 0 || (!hsWrite.has(key) && sets.every((s) => {
                                return isEqual(s.v, get(_v, [s.k]))
                            }))
                            if (isSame) {
                                rests[i] = {
                                    n: 1,
                                    nInserted: 0,
                                    nModified: 0,
                                    ok: 1,
                                }
                                return
                            }

                            //sql, 單一UPDATE語句由WHERE主鍵原子完成查找與更新
                            addWrite({
                                i,
                                kind: 'update',
                                sql: getUpdate(opt.cl, cols, v, opt.pk, get(v, [opt.pk])),
                            }, key)
                            return
                        }

                        //主鍵不存在且未開啟autoInsert則不寫入以免無中生有
                        if (!autoInsert) {
                            rests[i] = {
                                n: 0,
                                nInserted: 0,
                                nModified: 0,
                                ok: 1,
                            }
                            return
                        }

                        //sql, 單一INSERT語句由主鍵之唯一約束原子完成檢查與寫入
                        addWrite({
                            i,
                            kind: 'insert',
                            sql: getInsert(opt.cl, cols, v),
                        }, key)
                    })

                    //isNext, 該寫入未生效而須於下一回合重新預讀後再決定語句: 更新未命中任何列(已被他方刪除, 改走插入)、插入撞既有主鍵(已由他方或同批較前者插入, 改走更新)
                    let isNext = (rr, j) => {
                        return writes[j].kind === 'update' ? rr.ok && !(get(rr, 'n', 0) > 0) : rr.errorCode === CODE_DUP_KEY
                    }

                    //run, 各寫入彼此獨立故不中止; 遇他方鎖定者只重做未生效之各筆, 同批內主鍵相同者依輸入順序生效
                    if (size(writes) > 0) {
                        let rWrite = await runLocked(si.jet.run, map(writes, (w) => {
                            return {
                                type: 'execute',
                                sql: w.sql,
                                stopOnError: false,
                            }
                        }), {}, wait, map(writes, 'key'), isNext)

                        //check, 連線開啟重試耗盡或執行檔整批失敗, 影響本次操作之全部數據, 屬整批性錯誤而非逐筆失敗(T4)
                        if (isBatchFailed(rWrite)) {
                            throw new Error(rWrite.error)
                        }

                        each(writes, (w, j) => {
                            let rr = get(rWrite, ['results', j], null)

                            //check, 留待下一回合: 同鍵之較前者須重新預讀故本筆未送出者, 或本筆自身須重新預讀者
                            if (rr === null || isNext(rr, j)) {
                                return
                            }

                            if (rr.ok) {
                                let isInsert = w.kind === 'insert'
                                rests[w.i] = {
                                    n: 1,
                                    nInserted: isInsert ? 1 : 0,
                                    nModified: isInsert ? 0 : 1,
                                    ok: 1,
                                }
                                if (isInsert) {
                                    inserteds.push(w.i)
                                }
                                return
                            }

                            //其餘錯誤視為本筆失敗, 不中斷整批, 由呼叫端以ok與err判讀
                            rests[w.i] = {
                                n: 1,
                                nInserted: 0,
                                nModified: 0,
                                ok: 0,
                                err: getErrMsg(rr.error), //Jet之錯誤文字(外來值)建立時即遮(R-DIAG)
                            }
                        })
                    }

                    //pends, 取仍未定案者
                    pends = []
                    each(rests, (v, k) => {
                        if (v === null) {
                            pends.push(k)
                        }
                    })
                }

                //check, 重試耗盡仍未定案
                each(pends, (i) => {
                    rests[i] = {
                        n: 1,
                        nInserted: 0,
                        nModified: 0,
                        ok: 0,
                        err: `can not save data[${i}].${opt.pk} in ${nTry} tries`,
                    }
                })

            }

            //res
            res = rests

        }
        catch (err) {
            isErr = true
            res = outErr(err, si) //外來值經diag.err, 本套件之固定詞彙原樣(R-DIAG)
        }
        finally {

            //close, 關閉本次自行建立之實例(各實例自帶sequelize, 見R-LIFE)
            if (instance === null && si !== null) { //內部自動初始化得close
                await closeSi(si, 'save')
            }

        }

        //check
        if (isErr) {
            emitError('save', data, res)
            return Promise.reject(res)
        }

        //emit, 逐筆事件於各筆結果定案後依輸入順序發出, 且早於整批change
        each(res, (v, k) => {
            if (arrHas(k, inserteds)) {
                emitChange('insert', [data[k]], v)
            }
            if (v.ok === 0) {
                emitError('save', [data[k]], v.err)
            }
        })

        //emit, 須於結果定案後發出
        emitChange('save', data, res)

        return res
    }


    /**
     * 刪除數據
     *
     * 註: 回傳陣列恆與輸入等長，各筆之n與nDeleted皆為主鍵命中筆數，值為0或1，未命中為0且屬正常結果
     * 註: 判斷某筆是否真的被刪除一律以nDeleted為準
     * 註: 未帶有效主鍵者為該筆之輸入問題，回ok為0與err且不送查詢條件(以免無效值被轉為null而誤中其他數據)，
     * 不中斷其餘筆數，以此與[主鍵未命中]之ok為1區辨
     * 註: 主鍵值依主鍵欄型別正規化(見類別註解)；型別不符者該筆ok為0並附err；
     * 超過255字元之字串類主鍵視為未命中且不送Jet(ok為1、n為0)，因Jet對超過255字元之字面值會截斷後比對，送出將刪除另一列
     * 註: 字串良構檢核(見類別註解)：主鍵含NUL或孤立代理者該筆ok為0並附err(invalid id: 原因 at [data[索引].主鍵欄]，不回顯值；原為靜默回ok為1)，
     * 同批其餘筆照常處理，且先於初始化(匯入model)，故全數不合格時不載入model、不開啟資料庫檔、不送Jet；刪除不檢資料欄位
     * 註: 主鍵給了而非字串(布林、物件、陣列、BigInt、Symbol、String與Number包裝物件等，第557項, R-PKGIVEN)為無效主鍵，該筆ok為0並附err(既有處置，訊息維持invalid data[索引].主鍵欄)，不刪除任何列；
     * 讀取即拋錯之data與option(見類別註解之R-READABLE)：發出一次error事件(data為null)後reject固定詞彙，不刪除任何列
     * 註: 列之主鍵欄為繼承(原型鏈上，不論值之型別)或自有不可列舉者視為未給主鍵(第569項，見類別註解之R-PKOWN-01)：該筆ok為0並附err(既有之invalid data[索引].主鍵欄)，不刪除庫內同值之列
     * 註: 本函數不受opt.autoGenPk影響，於任一設定下皆不補值
     * 註: 由DELETE語句自身之影響列數判定命中，不另行查詢以免多一次往返且與刪除間存在競態
     * 註: 遇他方鎖定之各筆等候後重做(見類別註解)，其餘筆之結果不變，同批內主鍵相同之各筆依輸入順序刪除故計入nDeleted者恆為首筆，至opt.queryTimeoutMs仍未解除者該筆ok為0並附Jet之錯誤；執行檔整批失敗而沒有任何逐筆結果者整批reject
     *
     * @memberOf WOrmMdb
     * @param {Object|Array} data 輸入數據物件或陣列，會查找各數據的opt.pk值，有存在者就刪除
     * @param {Object} [option={}] 輸入設定物件，預設為{}
     * @param {Object} [option.instance=null] 輸入實例instance物件，預設為null
     * @returns {Promise} 回傳Promise，resolve回傳與輸入等長之刪除結果陣列[{n,nDeleted,ok}]，reject回傳錯誤訊息
     */
    async function del(data, option) { //data、option為呼叫當下之快照(見snapData、snapOpt)

        //instance, 不論有無數據皆先讀取; option讀取即拋錯者依原失敗通道處置(R-READABLE)
        let instance = null
        try {
            instance = getOpt(option, 'instance', null)
        }
        catch (err) {
            return rejectIn('del', err)
        }

        //check, data恆為列陣列(呼叫當下之快照, 見snapData), 其後檢核與刪除皆只使用此份; 長度為0者為無數據
        if (size(data) === 0) {
            return []
        }

        //isErr, res
        let isErr = false
        let res = null

        //chkWf, 主鍵(含NUL或孤立代理)之良構預檢, 須先於初始化(匯入model)、讀取與刪除; 不合格者該筆ok為0並附err, 不中斷同批其餘筆, 亦不送Jet
        let msgs = null
        try {
            msgs = chkWf(data, false)
        }
        catch (err) {
            //走訪時呼叫端數據之存取器或Proxy陷阱拋出(外來值)
            let e = outErr(err)
            emitError('del', data, e)
            return Promise.reject(e)
        }

        //rests, 逐筆結果, 未定案者為null
        let rests = map(msgs, (m) => {
            if (m === null) {
                return null
            }
            return {
                n: 0,
                nDeleted: 0,
                ok: 0,
                err: m,
            }
        })

        //nPend, 預檢後尚待處理之筆數, 為0則無需初始化與連線
        let nPend = size(rests.filter((v) => {
            return v === null
        }))

        //si
        let si = instance
        if (instance === null && nPend > 0) {
            si = await initAdodb()
        }

        try {

            //check, 全數於預檢即已定案
            if (nPend > 0) {

                //check
                if (si.err) {
                    throw si.err
                }

                //check, 確認model存在, 令資料表設定有誤時為整批性錯誤
                let md = getMd(si)
                let pkType = getMdPkType(md)

                //dels, 具有效主鍵者方送出刪除
                let dels = []
                each(data, (v, k) => {

                    //check, 預檢不合格者已定案
                    if (rests[k] !== null) {
                        return
                    }

                    //pkv, r
                    let pkv = isRow(v) ? get(v, [opt.pk]) : undefined
                    let r = normPk(pkv, pkType)

                    //check, 未帶有效主鍵者不補值亦不送查詢, 直接視為該筆無法處理
                    if (r.kind === 'invalid') {
                        rests[k] = {
                            n: 0,
                            nDeleted: 0,
                            ok: 0,
                            err: `invalid data[${k}].${opt.pk}`,
                        }
                        return
                    }

                    //check, 型別不符者為該筆無法處理
                    if (r.kind === 'mismatch') {
                        rests[k] = {
                            n: 0,
                            nDeleted: 0,
                            ok: 0,
                            err: `invalid data[${k}].${opt.pk}, type mismatch with pk column [${opt.pk}] in model [${opt.cl}]`,
                        }
                        return
                    }

                    //check, 不可能存在者為未命中且不送Jet(送出時Jet會截斷超長字面值而刪除另一列)
                    if (r.kind === 'cannot') {
                        rests[k] = {
                            n: 0,
                            nDeleted: 0,
                            ok: 1,
                        }
                        return
                    }

                    //寫回正規化值, 令事件之數據與實際送出者一致, 並定為唯讀
                    v[opt.pk] = r.v
                    lockPk(v)

                    dels.push({
                        k,
                        key: kLoose(r.v),
                        sql: getDeleteByPk(opt.cl, opt.pk, r.v),
                    })
                })

                //run, 各刪除彼此獨立故不中止; 遇他方鎖定者只重做未生效之各筆, 同批內主鍵相同者依輸入順序生效
                if (size(dels) > 0) {
                    let r = await runLocked(si.jet.run, map(dels, (v) => {
                        return {
                            type: 'execute',
                            sql: v.sql,
                            stopOnError: false,
                        }
                    }), {}, genLockWait(opt.queryTimeoutMs), map(dels, 'key'))

                    //check, 連線開啟重試耗盡或執行檔整批失敗, 影響本次操作之全部數據, 屬整批性錯誤而非逐筆失敗(T4)
                    if (isBatchFailed(r)) {
                        throw new Error(r.error)
                    }

                    each(dels, (v, j) => {
                        let rr = get(r, ['results', j], null)

                        if (rr && rr.ok) {

                            //nDel, n與nDeleted皆為主鍵命中筆數, 未命中為0且屬正常結果
                            let nDel = isnum(rr.n) ? rr.n : 0

                            rests[v.k] = {
                                n: nDel,
                                nDeleted: nDel,
                                ok: 1,
                            }
                            return
                        }

                        //rest, 本筆失敗不中斷整批
                        rests[v.k] = {
                            n: 1,
                            nDeleted: 0,
                            ok: 0,
                            err: getJetErrMsg(rr, 'can not delete data'), //Jet之錯誤文字(外來值)建立時即遮(R-DIAG)
                        }
                    })
                }

            }

            //res
            res = rests

        }
        catch (err) {
            isErr = true
            res = outErr(err, si) //外來值經diag.err, 本套件之固定詞彙原樣(R-DIAG)
        }
        finally {

            //close, 關閉本次自行建立之實例(各實例自帶sequelize, 見R-LIFE)
            if (instance === null && si !== null) { //內部自動初始化得close
                await closeSi(si, 'del')
            }

        }

        //check
        if (isErr) {
            emitError('del', data, res)
            return Promise.reject(res)
        }

        //emit, 逐筆失敗於各筆結果定案後依輸入順序發出, 且早於整批change
        each(res, (v, k) => {
            if (v.ok === 0) {
                emitError('del', [data[k]], v.err)
            }
        })

        //emit, 須於結果定案後發出
        emitChange('del', data, res)

        return res
    }


    /**
     * 依條件刪除多筆數據(破壞性操作，須審慎使用，非必要不用；刪除單筆請用del)，需與del分開，避免未傳數據導致直接刪除全表
     *
     * 使用須知:
     * 1. 不給條件即刪除全部數據: find未給、為undefined或為{}時，刪除資料表內全部數據，不另行確認。給了條件才是部分刪除。
     * 2. 傳了值卻不是條件物件(null、陣列含[]與[{...}]、字串、數值、布林、函數、Date、RegExp、Map、Set、類別實例等)
     *    一律整批reject，不視為{}，不刪除任何數據。
     * 3. 條件僅支援系列白名單: 欄位等值{欄:純量}(多欄為AND)、欄位運算子$eq $ne $gt $gte $lt $lte(值為純量)與
     *    $in $nin(值為純量陣列，各至多2000個元素)、文件層$and $or(值為條件物件之非空陣列，至多999項)。純量為字串、有限數字、布林、有效Date；
     *    null僅可用於欄位等值、$eq、$ne。白名單外之運算子($not $nor $regex $options $exists $where $expr $like $ilike等)、
     *    欄位層$and/$or、子查詢、函數值、Symbol鍵、undefined值、空的$nin/$and/$or等一律整批reject，
     *    訊息為invalid find: 原因 at [路徑]，且不刪除任何數據。
     * 4. 與select共用同一檢核與同一條件，select(find)命中之數據即本函數刪除之數據；建議先以select(find)確認命中範圍再刪除；
     *    整個find內相異主鍵值總數亦至多2000(跨陣列合計)；主鍵之$ne:null與其他欄位相同，意為[非NULL]，命中全部列；主鍵之範圍運算子依欄位型別比較(見select)。
     * 5. 條件值若來自可能為undefined、null或空陣列之變數，呼叫端須先自行判斷；undefined值會reject而非被忽略，
     *    空的$nin會reject，$in:[]則為恆假(刪除0筆)；注意delAll({pk:{$ne:變數}})於變數為null時等同全刪(非NULL主鍵之列全部命中，與非主鍵欄相同)。
     *    DATE欄之日期條件以牆上時間(浮動時間)比較，負偏移時區主機以DATE範圍條件刪除時亦不誤刪9999年末日之哨兵列(原已知限制LF8，第87項B4已解；見select之使用須知6.)。
     *    條件引用model宣告為非Jet可對應欄型(TIME、ENUM、JSON、BLOB等)之欄時整批reject，不刪除任何數據(見select之使用須知7.)。
     * 6. 語意差異(SQL式): $ne/$nin不命中NULL(三值邏輯)；字串比對不分大小寫(Jet)。需明確表達時可用可攜寫法:
     *    排除NULL為{$and:[{f:{$ne:null}},{f:{$ne:x}}]}，含NULL為{$or:[{f:null},{f:{$ne:x}}]}。
     *
     * 註: n與nDeleted皆為實際刪除筆數，兩者恆相等，n不得取全表筆數；條件無命中時回{n:0,nDeleted:0,ok:1}，不視為錯誤
     * 註: 僅[未給、undefined、無任何自有鍵之條件物件]視為無條件；條件之入口形狀檢核先於載入model、讀取與刪除，未通過者不開啟資料庫檔、不送SQL，
     * 以整批性錯誤reject(發出一次error事件，不發change事件)；欄位名或值型別不合者於讀取全表之後才由轉譯層reject，不刪除任何數據
     * 註: 帶條件時先以與select相同之記憶體過濾取得命中數據之主鍵清單，再依主鍵逐筆以DELETE … WHERE 主鍵 =刪除，
     * 令刪除範圍與select(find)之結果完全一致；若逕將條件送Jet，因Access不支援$in、$nin等運算子，
     * 會出現[select查得到但delAll刪不到]或反之之不一致
     * 註: 不用IN清單刪除，因Jet對長字串之IN與=不等價(已實測255個é之主鍵IN不中而=命中)，用IN會使命中之列刪不到
     * 註: 逐筆之DELETE於單次exe往返內以交易包覆，令任一筆失敗時整體回滾而不留下部份刪除
     * 註: 遇他方鎖定者整體未生效，等候後重做(見類別註解)，至opt.queryTimeoutMs仍未解除則以Jet之錯誤reject，不刪除任何數據
     * 註: 帶條件時命中之判定依查詢當下之數據，刪除只依主鍵：查詢與刪除之間，他行程改過之列縱使不再符合條件仍會被刪除
     *
     * @memberOf WOrmMdb
     * @param {Object} [find={}] 輸入刪除條件物件(系列白名單，規則見上)，不給予find則代表刪除全部數據，非條件物件或白名單外運算子整批reject
     * @param {Object} [option={}] 輸入設定物件，預設為{}
     * @param {Object} [option.instance=null] 輸入實例instance物件，預設為null
     * @returns {Promise} 回傳Promise，resolve回傳刪除結果{n,nDeleted,ok}，reject回傳錯誤訊息
     */
    async function delAll(find, option) { //find、option為呼叫當下之快照(見snapFind、snapOpt)

        //instance, option讀取即拋錯者依原失敗通道處置(R-READABLE)
        let instance = null
        try {
            instance = getOpt(option, 'instance', null)
        }
        catch (err) {
            return rejectIn('delAll', err)
        }

        //isErr, res
        let isErr = false
        let res = null

        //si, inited為本次是否自行初始化(壞find不初始化, 故不得關閉他次呼叫所建之sequelize)
        let si = instance
        let inited = false

        try {

            //check, 條件之入口檢核為第一步, 先於初始化(匯入model)、讀取與刪除, 與select共用normFind, 其後只用複本(R-WL-01)
            let fd = takeFind(find)

            //initAdodb
            if (instance === null) {
                inited = true
                si = await initAdodb()
            }

            //check
            if (si.err) {
                throw si.err
            }

            //check, 確認model存在, 令資料表設定有誤時為整批性錯誤
            getMd(si)

            //nDel
            let nDel = 0

            if (Reflect.ownKeys(fd).length === 0) {
                //無條件, 直接清空全表, 不需先取主鍵清單
                //註: fd為cvOrmFind之複本, 無自有鍵者僅限未給、undefined與{}(R-WL-02), 其餘一律經findAll

                let r = await runLocked(si.jet.run, [{ type: 'execute', sql: getDeleteAll(opt.cl) }], {}, genLockWait(opt.queryTimeoutMs))

                //check, 以執行檔所給之錯誤文字reject
                if (!r.ok) {
                    throw r.error
                }

                //nDel
                let n = get(r, ['results', 0, 'n'])
                nDel = isnum(n) ? n : 0

            }
            else {
                //有條件, 以與select相同之過濾取得命中數據

                //rs
                let rs = await findAll(si, fd, 'delAll')

                //pkvs, 命中數據之主鍵
                let pkvs = []
                each(rs, (v) => {
                    let pkv = get(v, [opt.pk])
                    if (!isEffPk(pkv)) {
                        //無有效主鍵者無從精確定位, 不得靜默略過而使刪除少於預期
                        throw ownErr(`can not delete data without valid ${opt.pk}`)
                    }
                    pkvs.push(pkv)
                })

                if (size(pkvs) > 0) {

                    //cmds, 逐筆以=語句刪除, 不用IN: Jet對長字串之IN與=不等價(已實測255個é之主鍵IN不中), 改用IN會使命中之列刪不到
                    let cmds = map(pkvs, (v) => {
                        return {
                            type: 'execute',
                            sql: getDeleteByPk(opt.cl, opt.pk, v),
                        }
                    })

                    //run, 以交易包覆令任一筆失敗時整體回滾
                    let r = await runLocked(si.jet.run, cmds, { useTransaction: true }, genLockWait(opt.queryTimeoutMs))

                    //check
                    if (!r.ok) {
                        throw new Error(r.error)
                    }

                    //nDel
                    each(r.results, (rr) => {
                        nDel += isnum(rr.n) ? rr.n : 0
                    })
                }
            }

            //res, 條件無命中時為0且屬正常結果
            res = {
                n: nDel,
                nDeleted: nDel,
                ok: 1,
            }

        }
        catch (err) {
            isErr = true
            res = outErr(err, si) //外來值經diag.err, 本套件之固定詞彙原樣(R-DIAG)
        }
        finally {

            //close, 關閉本次自行建立之實例(各實例自帶sequelize, 見R-LIFE)
            if (inited && si !== null) { //內部自動初始化得close(si為null代表初始化未完成, 無從關閉)
                await closeSi(si, 'delAll')
            }

        }

        //check
        if (isErr) {
            emitError('delAll', null, res)
            return Promise.reject(res)
        }

        //emit, 須於結果定案後發出
        emitChange('delAll', null, res)

        return res
    }


    /**
     * 取連結所指之種類
     *
     * 註: wsemi之fsGetEntryKind不跟進連結，故以statSync取之
     *
     * @ignore
     * @param {String} fp 輸入連結之路徑字串
     * @returns {Object} 回傳結果物件，成功為{success}，值為file、none(所指不存在)或other(資料夾等)，失敗為{error}
     */
    function getLinkKind(fp) {
        try {
            return { success: fs.statSync(fp).isFile() ? 'file' : 'other' }
        }
        catch (err) {
            return err.code === 'ENOENT' ? { success: 'none' } : { error: err }
        }
    }


    /**
     * 創建mdb資料庫檔案
     *
     * 註: 建出者為空庫，資料表需另建
     * 註: opt.storage所指者已是檔案時不重建而回傳existed，為連結者依連結所指之種類判定(指向檔案回傳existed，指向不存在者視同不存在而建立)；
     * 為資料夾、指向資料夾之連結或其他種類者reject固定詞彙invalid opt.storage: must be a file or not exist；
     * 無從得知其狀態(權限不足、連結循環等)者reject固定詞彙can not get state of opt.storage並附系統錯誤碼code；兩者皆發出一次error事件，不回顯路徑，不建立任何檔案
     * 註: 建立失敗時reject系統所給之一般性訊息，不附原因；常見原因為上層資料夾不存在、檔名不合法或過長、資料庫密碼(帳號:密碼)超過20字元
     *
     * @memberOf WOrmMdb
     * @returns {Promise} 回傳Promise，resolve回傳創建結果created或existed，reject回傳錯誤訊息
     */
    async function createStorage() {

        //kind, 目前之種類, 讀不到狀態者不視為不存在
        let kind = null
        try {
            kind = chkFsResult(fsGetEntryKind(opt.storage), 'can not get state of opt.storage')

            //連結者以其所指之種類為準(其他函數本即經連結讀寫該檔)
            if (kind === 'link') {
                kind = chkFsResult(getLinkKind(opt.storage), 'can not get state of opt.storage')
            }
        }
        catch (err) {
            return rejectIn('createStorage', markOwnErr(err))
        }

        //check, 已存在不重建
        if (kind === 'file') {
            return 'existed'
        }

        //check, 資料夾等非檔案者不得視為已有資料庫
        if (kind !== 'none') {
            return rejectIn('createStorage', ownErr('invalid opt.storage: must be a file or not exist'))
        }

        //create, 以ADOX建立新Jet4 mdb檔, 有密碼則建立加密檔
        let jet = createJet()

        try {
            await jet.create()
        }
        catch (err) {
            //Jet(ADOX)之錯誤文字、執行檔之取得或執行失敗(外來值)經diag.err; 固定詞彙原樣(R-DIAG)
            let e = outErr(err)
            emitError('createStorage', null, e)
            return Promise.reject(e)
        }

        return 'created'
    }


    /**
     * 由資料表物件生成各資料表的models資料
     *
     * 註: 表名須可作為檔名、型別須為sequelize之DataTypes之鍵，有任一不合者於建立資料夾與寫檔之前同步throw固定詞彙(invalid table name、invalid type)；建立資料夾失敗與某檔寫出失敗亦同步throw(invalid fd、can not write model file)，已寫出者不回復
     * 註: 其診斷輸出(檔案路徑、存檔失敗之錯誤)經本實例之診斷輸出單一出口(wsemi之getDiag實例，以第4個引數傳給w-orm-reladb，須≥1.1.18)，預設只輸出固定標籤與{name,type[,errType,errCode]}，opt.logDetail與opt.funLog可取得遮罩後之細節
     *
     * @memberOf WOrmMdb
     * @param {String} [fd='./models'] 輸入models儲存的資料夾名稱字串，undefined與null為未給，給了而不是有內容之字串者拋出Error('invalid fd: must be a non-empty string')，任一段以點結尾者亦拋出(invalid fd: must not end with a dot)，兩者皆不寫任何檔，預設'./models'
     * @param {Object} [tabs={}] 輸入各資料表物件，預設{}
     * @param {Object} [opt={}] 輸入設定物件，預設{}
     * @param {String} [opt.type='js'] 輸入資料表類型字串，預設'js'
     */
    function genModelsByTabs(...input) {

        //fd之檢核(給了而無效者拒絕, 未給者為./models)由w-orm-reladb為之(R-STOREOPT), 與建構之opt.fdModels同一份規則, 此處不重複檢核

        //第4個引數diag為本實例之診斷輸出出口(R-DIAG-05): w-orm-reladb 1.1.18之genModelsByTabs以其diag參數契約接受wsemi之getDiag實例(函數且帶brief),
        //只以固定標籤呼叫(generate file:、save file catch; safe之鍵name、type, 本實例之SAFE_KEYS含之), 不合契約者改用其預設出口; logDetail與funLog即由diag承接, 不替換全域console;
        //依賴須≥1.1.18(package.json之下限), 1.1.17以前之diag參數非wsemi實例之契約
        _genModelsByTabs(input[0], input[1], input[2], diag)
    }


    /**
     * 把一列攤平為只含自有可列舉資料屬性之純物件，並恆具自有之主鍵欄(見sgud/rule/rulebook_data.md之R-WF-04與rulebook_pk.md之R-PKOWN-01)
     *
     * 註: 只取呼叫端自有可列舉之屬性(同w-orm-reladb)：繼承而來者(原型鏈上之值、類別之getter)與自有不可列舉者不取、不寫入、不讀取，物件自帶之toJSON不被呼叫；
     * insert、insertBulk、save皆經同一份攤平後之複本，故同一輸入於各函數所存之內容相同
     * 註: 輸入為copyRows之複本：自有之存取器已讀取一次而成為資料屬性、位元組值已複製、繼承之存取器已遮蔽，故攤平後不再有存取器或原型鏈上之讀取
     * 註: 原型為Object.prototype或null者已是純資料，不另建物件；另建者之原型為Object.prototype，copyRows於複本上對該原型所作之遮蔽由hides重建(R-OWNDATA-01)
     * 註: 攤平後無自有可列舉之主鍵欄者，一律定義自有可列舉而值為undefined之主鍵欄，其後之判定、補值與刪除皆視為未帶(第569項)：不論此刻經原型鏈讀不讀得到值皆遮蔽，
     * 令排隊與初始化期間共用原型(如Object.prototype)之改動不影響本次操作；以defineProperty定義而非賦值，因原型上之同名屬性為唯讀時賦值會拋錯
     * 註: 以defineProperty定義, 避免名稱為__proto__時改動原型
     *
     * @ignore
     * @param {Object} v 輸入一列數據(copyRows之複本)
     * @param {Object} hides 輸入Object.prototype上須遮蔽之存取器之屬性描述子
     * @returns {Object} 回傳攤平後之列
     */
    function flatRow(v, hides) {
        let def = (o, k, value) => {
            Object.defineProperty(o, k, { value, writable: true, enumerable: true, configurable: true })
        }
        let o = v
        let proto = Object.getPrototypeOf(v)
        if (proto !== Object.prototype && proto !== null) {
            o = Object.create(Object.prototype, hides)
            for (let k of Object.keys(v)) {
                def(o, k, v[k])
            }
        }
        if (!Object.prototype.propertyIsEnumerable.call(o, opt.pk)) {
            def(o, opt.pk, undefined)
        }
        return o
    }


    //isDataReadable, 複製後之data(d)經判斷函數判為無效時, 以wsemi之chkReadable判其可讀性(第557項, R-READABLE; P4), 回傳是否可讀:
    //標籤為[object Object]者探ownKeys(讀自有鍵並沿原型鏈, 為iseobj之for...in讀取之超集); 其餘標籤不加ownKeys
    //(chkReadable之ownKeys對型別陣列與Buffer亦列舉全部索引, wsemi批10前之繞過, 與w-orm-lmdb同); 標籤讀取拋錯者視為不可讀; 陣列之複本恆為普通陣列(見copyRows.mjs), 恆可讀
    let isDataReadable = (d) => {
        let o = {}
        try {
            if (Object.prototype.toString.call(d) === '[object Object]') {
                o.ownKeys = true
            }
        }
        catch (err) {
            return false
        }
        return chkReadable(d, o) === ''
    }


    //snapData, 數據於呼叫當下即同步複製(copyRows)並攤平各列, 一律以列陣列(無資料者為空陣列)交給insert、insertBulk、save、del(第66項, 見sgud/rule/rulebook_data.md之R-WF與rulebook_evt.md之R-OWNDATA-01);
    //檢核與寫入皆作用於同一份複本; 各列之主鍵欄於攤平時依複本判定自有可列舉性(繼承或自有不可列舉者視為未帶, 第569項, R-PKOWN-01);
    //同一物件出現多次者各列各自複製, 不共用參照(R-ROWFORM-01); 不採用輸入陣列(或其子類別)自帶之map, 以免批次被改變型別或靜默變成零筆; 洞視同undefined;
    //無資料之判定(空陣列、唯一元素為無效值〔null、undefined、空字串、NaN、空陣列〕之陣列、非物件、沒有任何自有可列舉字串鍵之單一物件)見hasRows.mjs, 先於攤平;
    //陣列只有一個物件而該物件沒有自有欄位者仍為一列, 依未帶主鍵處置(R-ROWFORM-01), 與同批多列時一致
    //複製拋錯者(第557項, R-READABLE; A3), 不論頂層(已撤銷之Proxy、陷阱或Symbol.toStringTag拋錯者)或巢狀(列之id與欄位值、陣列之元素、u8a等欄為已撤銷之Proxy或拋錯之存取器)、
    //不論原因(原型為null之Date、過深之巢狀、緩衝區已分離或已縮小至容不下所指範圍等無法複製者亦同), 一律不轉出拋出者之原訊息, 由snap轉為固定詞彙invalid data: must be a readable value(error事件恰一次且data為null), 資料庫不變
    //判為無資料者(P4): 於該分支內以isDataReadable分辨「不可讀」與「可讀而型別不符」(5、null、空物件、空陣列等, 照既有: 回n為0之空結果); 探針只在判無效之分支內, 有效輸入不多讀
    let snapData = (data) => {
        let rows = copyRows(data, opt.pk)
        if (!hasRows(rows)) {
            if (!isDataReadable(rows)) {
                throw ownUnreadable('data')
            }
            return []
        }
        let hides = Object.getOwnPropertyDescriptors(copyRows({}, opt.pk)) //空列之複本只有遮蔽用之屬性, 通常一個也沒有
        return map(Array.isArray(rows) ? rows : [rows], (v) => (isRow(v) ? flatRow(v, hides) : v))
    }

    //snapPk, selectByPk之主鍵於呼叫當下之快照: 有效者為原始值而不會被改動, 其餘只須於呼叫當下判定可讀與否
    let snapPk = (pk) => {
        let isObj = pk !== null && (typeof pk === 'object' || typeof pk === 'function')
        return { v: pk, isReadable: !isObj || chkReadable(pk) === '' }
    }

    //snap, 引數於呼叫當下即同步取快照(R-CALLSNAP-01): useStable時各函數經佇列延後執行(pmQueue於執行前delay), 若於函數內才讀取,
    //呼叫端於呼叫後立即改動原物件(如重用同一陣列、改動共用之原型)會影響實際檢核與執行之值; 各函數內只使用快照
    //snapArg, 第一個引數取快照之函數, 拋錯者(只有snapData)為數據不可讀; 其餘為option
    let snap = (mode, snapArg, fn) => {
        return function(arg, option) {
            let a
            try {
                a = snapArg(arg)
            }
            catch (err) {
                return rejectIn(mode, ownUnreadable('data'))
            }
            return fn(a, snapOpt(mode, option))
        }
    }


    //queue, 使用穩定模式時用佇列(同時最大執行數1且先進先執行)處理高併發之情形
    //若沒管控, access mdb於同一行程內併發操作有機會出現非預期錯誤
    let queue = (fn) => (opt.useStable ? (...args) => pmq(fn, ...args) : fn)


    //bind
    ee.createStorage = createStorage
    ee.genModelsByTabs = genModelsByTabs
    ee.init = initAdodb
    ee.select = snap('select', snapFind, queue(select))
    ee.selectByPk = snap('selectByPk', snapPk, queue(selectByPk))
    ee.insert = snap('insert', snapData, queue(insert))
    ee.insertBulk = snap('insertBulk', snapData, queue(insertBulk))
    ee.save = snap('save', snapData, queue(save))
    ee.del = snap('del', snapData, queue(del))
    ee.delAll = snap('delAll', snapFind, queue(delAll))

    return ee
}


//ensureBins, 預先取得並校驗外部執行檔connMDB.exe(離線部署前於連網機器呼叫, 見README), 以靜態屬性匯出以維持單一default匯出
WOrmMdb.ensureBins = ensureBins


export default WOrmMdb
