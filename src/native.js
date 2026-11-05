// Bridges to native Android features when running inside the Capacitor app.
// On the web every function falls back to standard browser behaviour.
import { Capacitor } from '@capacitor/core';
import { download } from './ui.js';
import { t } from './i18n.js';

export const isNative = Capacitor.isNativePlatform();

/** Save/share a text file: Android share sheet in the app, normal download on the web. */
export async function saveTextFile(filename, text, mime = 'application/geo+json') {
  if (!isNative) {
    download(filename, text, mime);
    return;
  }
  const { Filesystem, Directory, Encoding } = await import('@capacitor/filesystem');
  const { Share } = await import('@capacitor/share');
  const res = await Filesystem.writeFile({ path: filename, data: text, directory: Directory.Cache, encoding: Encoding.UTF8 });
  await Share.share({ title: filename, files: [res.uri], dialogTitle: t('finds.shareTitle') });
}

/** Android back button: run `handler`; if it returns false, leave the app. */
export async function onBackButton(handler) {
  if (!isNative) return;
  const { App } = await import('@capacitor/app');
  App.addListener('backButton', () => {
    if (!handler()) App.exitApp();
  });
}
