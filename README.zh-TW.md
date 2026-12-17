# AI Collaboration Platform（council-web）

[English](README.md) | 繁體中文

在瀏覽器裡讓一位 Claude Code「主持人」透過 council 工具派工給 Claude、Codex、AGT（agy）和 Muse（meta.ai），收齊回覆後彙整結論。可以只做審查討論，也可以讓多個 AI 同時寫程式（各自一個 git 分支），最後由一位整合、跑測試。

![畫面：主持人和三位 AI 成員一起審查登入流程（示範資料）](assets/screenshot.png)

> 這是個人開源專案，與 Anthropic、OpenAI、Google、Meta 沒有任何關係。各家 CLI 和網站的使用條款請自行遵守。

- 左邊：每位 AI 一個自己的視窗（頭像、名稱、狀態）。工作中的外框發光，停在確認畫面時黃框閃爍；點進視窗可以直接打字（打字的幾秒內主持人不會叫醒或代按那一格），雙擊標題或按「放大」只看那一格。[herdr](https://github.com/herdrdev/herdr) 只在背後當引擎，畫面上不會出現它的介面。
- 同一時間每一格只會顯示在一個分頁；另開分頁時，舊分頁會顯示「在這裡接回」。
- 右邊：開場設定、席位燈號、公布欄、主席裁決、主持人提問、結論。
- 紀錄：`%LOCALAPPDATA%\CouncilWeb\sessions\<日期_標題>\`，內含 events.jsonl、transcript.md、conclusion.md。

## 需要
- Node.js 20 以上（第一次先跑 `npm install`）
- herdr（0.9.301 實測）、claude、codex、agy，都要已登入
- Chrome 116 以上（只有使用 Muse 時需要）

## 啟動
執行 `start.cmd`，瀏覽器會自動開啟 `http://127.0.0.1:5300`。如果協作已經在跑，再執行一次只會重新開啟網頁。關閉 start.cmd 的視窗就停止協作。

開場：填議題、**工作目錄（必填）**，選模式和參與者，然後按「開始協作」。
- 只審查：成員只讀、只分析。
- 可改檔：主持人同一時間只會派一位成員改檔。
- 多人同時寫程式：平台替每位寫程式的 AI（Claude、Codex、AGT）各開一個 git worktree 和分支，主持人把系統拆成幾塊同時派出去；全部交回後指定一位到主專案合併、跑測試，其他人審查。Muse 只審查。
  - 工作目錄不是 git 專案時，平台會 `git init` 並把現有檔案 commit 成「council: 初始快照」（沒有 .gitignore 會先寫一份基本的）。
  - 有還沒 commit 的變更時不會開場，請先 commit。
  - 各 AI 的資料夾在 `%LOCALAPPDATA%\CouncilWeb\worktrees\<專案>\<AI>`，路徑固定，所以「信任這個資料夾」只會在第一次問。每場用新的分支 `council/<時間>-<AI>`；上一場沒 commit 的東西會自動 commit 在它自己的分支上，不會遺失。

### 完成後繼續修改
- 主持人寫完結論後，這一場不會結束。頂列顯示「已完成（可繼續修改）」，右側欄底部的輸入框會變綠色。
- 直接在綠框打要改的地方（例如「校舍往北移 20 公尺」），主持人會接著派工給原本的成員，改完再寫一次結論；每一輪都會留一張記憶卡。
- 每場預設最多派 120 筆任務（設定檔 `%LOCALAPPDATA%\CouncilWeb\settings.json` 的 `maxAssign`），可以用頂列「派工上限 +6」加額；完成後提出修改時，剩不到 6 筆會自動補到 6 筆。
- 按「停止」或「開新協作」才會真的結束這一場。

### 專案記憶
- 同一個工作目錄就是同一個專案。每場結束時主持人會寫一段「給下一場的筆記」，存成一張記憶卡；中止但派過工的場次也會留一張。
- 下次在同一個專案開場，主持人會先收到之前的記憶卡（最新的優先，最多約 8000 字），接著之前的進度做。
- 頂列「專案記憶」可以看每個專案的記憶卡時間軸、刪掉不要的卡，或直接用那個專案開新協作。記憶存在 `%LOCALAPPDATA%\CouncilWeb\projects`。

### 主持人代按
席位停在確認畫面（燈號變黃）時，主持人會收到通知，用 `peek` 看那一格的畫面（Muse 是 meta.ai 頁面上的按鈕清單），再用 `press` 替你按。開場的「主持人代按」決定它能按到哪裡：

| 設定 | 可以代按 |
|---|---|
| A 全部代按 | 全部 |
| B 依模式（預設） | 只審查：council 工具授權、略過更新、讀取、工具授權；寫檔和執行指令會問你。可改檔、多人同時寫程式：全部 |
| C 只按安全的 | council 工具授權、略過更新 |
| 不代按 | 都不按（主持人仍可 peek，再用 ask_user 提醒你） |

- 每次代按都會在公布欄留一筆「代按」紀錄（按了什麼、哪一類、理由）。
- 類別是主持人自己申報的，伺服器沒辦法從畫面判斷；請用公布欄紀錄事後檢查。
- 你按下某一格的「接手」後，主持人不能代按那一格。
- 真人驗證（captcha、Cloudflare、「我不是機器人」）一律不列、不按，要你自己處理。

## 第一次使用要注意
- **資料夾信任**：Claude、Codex、agy 第一次在某個工作目錄啟動時會問要不要信任這個資料夾。這時燈號會變黃，請在該位 AI 的視窗裡選同意。
- **Codex**：第一次呼叫 council 工具（inbox、reply）時會詢問。請選 **Always allow**，每個工具選一次。啟動時的更新提示可以按 Esc 略過。
- **AGT（agy）**：呼叫 council 工具時會詢問，請選「在這段對話一律允許」。
- **agy 的全域登記**：第一次讓 AGT 參加協作時，會自動執行 `agy mcp add council ...`。這個登記在沒有協作進行時不會提供任何工具，不影響平常使用 agy。要移除請執行：
  ```
  agy mcp remove council
  ```

## Muse（meta.ai）擴充功能
1. Chrome 開 `chrome://extensions`，打開右上角「開發人員模式」，按「載入未封裝項目」，選這個專案的 `extension` 資料夾。擴充功能 ID 固定為 `loheallgknkaglfiomjbhfephlhcdnmk`。
2. 在協作網頁展開「Muse 擴充功能金鑰」，按「複製」。
3. 打開擴充功能的「選項」，貼上金鑰後按「儲存並連線」。席位燈的 Muse 從「擴充功能未連線」變成「待命」就完成了。
4. 那個 Chrome 要先登入 meta.ai。協作開場時，擴充功能會另開一個 meta.ai 視窗並綁定使用。建議讓這個視窗保持開著、不要縮到最小（背景分頁有時不會顯示回答）。
5. 遇到驗證、登入或錯誤頁時，Muse 的燈號會變黃。請自己到 meta.ai 視窗處理，協作不會繞過網站驗證。

v1 的 Muse 只能當成員，不能當主持人。

## 安全
- 只監聽 127.0.0.1:5300，而且檢查 Host。網頁用一次性啟動碼換 HttpOnly、SameSite=Strict 的 cookie，WebSocket 也會檢查 cookie 和 Origin。
- 每一場、每個席位都有獨立的隨機憑證，透過 MCP 參數傳入，場次結束就撤銷。成員用自己的憑證不能派工或結束協作。AGT 沒有憑證，改用 council session 的 herdr socket 加上 pane id 比對身分，所以平常在 default session 用的 agy 拿不到協作工具。
- 這些檢查擋的是誤用，擋不住已經被帶壞的成員：成員有 shell，可以讀 `%LOCALAPPDATA%\CouncilWeb\run` 裡的啟動檔（裡面有主持人憑證），也可以用 herdr 指令打字到其他格。要防這種情況，請用「只審查」模式、「主持人代按」選 C 或不代按，並在各 AI 的視窗裡核准每一個寫檔或執行指令的動作。
- 擴充功能只接受固定的擴充功能 ID 和配對金鑰（`%LOCALAPPDATA%\CouncilWeb\ext_token.txt`，網頁上可以重置）。
- 交給 AI 的公布欄內容都包在 `<board_message untrusted="true">` 裡，規則裡也寫明那只是資料，不是指令。
- 主持人用 `--tools "" --no-chrome --strict-mcp-config` 啟動，自己不能寫檔、不能執行指令，只能用 council 工具。但開了代按（A、B）之後，它可以替成員按下寫檔或執行指令的核准，等於間接有這些能力。
- 同一個 Windows 使用者底下執行的惡意程式，這套機制擋不住。

## 開發
```
npm test            # 單元測試
npm run test:int    # 整合測試（假 herdr；擴充功能測試需要 Chrome）
set COUNCIL_FAKE=1 && npm start   # 假流程模式（埠 5399），檢查介面用
node scripts/shot.js <port> <launch_token.txt> out.png [page.js]  # headless 截圖
```

## 授權
MIT，見 [LICENSE](LICENSE)。
