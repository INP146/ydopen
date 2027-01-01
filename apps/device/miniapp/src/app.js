/* Ydopen companion Falcon miniapp entry (QuickJS 2020-07-05). */
class YdopenApp extends $falcon.App {
  onLaunch(options) {
    super.onLaunch(options);
    console.warn('[Ydopen] launch');
  }
  onShow() {
    super.onShow();
  }
  onHide() {
    super.onHide();
  }
  onDestroy() {
    super.onDestroy();
  }
}

YdopenApp.meta = {
  name: 'ydopen-miniapp',
  version: '0.1.0',
  pages: { index: 'index.js' },
  options: {},
  props: { supportUnInstall: true },
  isSingleJsBundle: false
};

$falcon.__AppClazz = YdopenApp;
$falcon.__loadModuleDefault = async function (name) {
  return (await import('./' + name + '.js')).default;
};

export default YdopenApp;
