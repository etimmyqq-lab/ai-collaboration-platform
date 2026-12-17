const $ = id => document.getElementById(id);
chrome.storage.local.get(['token', 'port']).then(v => { $('token').value = v.token ?? ''; $('port').value = v.port ?? 5300; });
$('save').onclick = async () => {
  await chrome.storage.local.set({ token: $('token').value.trim(), port: Number($('port').value) || 5300 });
  $('msg').textContent = '已儲存';
};
