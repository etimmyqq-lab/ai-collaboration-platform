// MCP 工具定義（/bus/tools 依席位角色過濾）
const obj = (props, required = []) => ({ type: 'object', properties: props, required });
const TOOL_DEFS = {
  assign: { description: '派一波任務給成員。tasks:[{to, task, ref_ids?}]，to 用成員英文代號；ref_ids 為要附上的公布欄訊息編號。', inputSchema: obj({ tasks: { type: 'array', items: obj({ to: { type: 'string' }, task: { type: 'string' }, ref_ids: { type: 'array', items: { type: 'integer' } } }, ['to', 'task']) } }, ['tasks']) },
  post: { description: '在公布欄發一則公告。', inputSchema: obj({ text: { type: 'string' } }, ['text']) },
  ask_user: { description: '問使用者一個需要他決定的問題；回覆前成員結果會先排隊。', inputSchema: obj({ question: { type: 'string' } }, ['question']) },
  finish: { description: '結束協作並寫下最終結論；memory 是留給這個專案下一場的筆記（做了什麼、重要決定、檔案與分支、還沒做完的事），會存成專案記憶卡。', inputSchema: obj({ conclusion: { type: 'string' }, memory: { type: 'string' } }, ['conclusion', 'memory']) },
  read_board: { description: '讀公布欄（since_seq 之後的訊息）。', inputSchema: obj({ since_seq: { type: 'integer' } }) },
  peek: { description: '看成員目前的畫面：CLI 回最後約 40 行文字；Muse 回 meta.ai 頁面上可按的按鈕清單與最後一段回答。', inputSchema: obj({ seat: { type: 'string' } }, ['seat']) },
  press: { description: '替成員按確認：CLI 給 keys（例如 ["enter"]、["down","enter"]、["1"]、["esc"]），Muse 給 button（peek 列出的編號）與 label（該按鈕文字）。CLI 只能在成員停在確認畫面時按，且只能用 enter, esc, tab, space, up/down/left/right, 1-9, y, n，一次最多 4 個。kind 為這次確認的類別：council_tool, skip_update, read, tool_permission, write, exec, other；reason 寫理由。超出授權會被退回，請改用 ask_user。', inputSchema: obj({ seat: { type: 'string' }, keys: { type: 'array', items: { type: 'string' } }, button: { type: 'integer' }, label: { type: 'string' }, kind: { type: 'string' }, reason: { type: 'string' } }, ['seat', 'kind', 'reason']) },
  inbox: { description: '讀取給你的新訊息（任務、回覆、使用者裁決）。被叫醒時呼叫。', inputSchema: obj({}) },
  reply: { description: '交回任務結果。只有一筆待辦時可省略 task_id。', inputSchema: obj({ text: { type: 'string' }, task_id: { type: 'integer' } }, ['text']) },
};
const toolsFor = names => names.map(name => ({ name, ...TOOL_DEFS[name] }));
module.exports = { TOOL_DEFS, toolsFor };
