# GIFちゃん

画面録画の動画を、GIFアニメに変えて保存する道具です。ドット絵やゲーム画面に向いています。

**開く: https://ykiwm.github.io/gifchan/**

- 動画もGIFも、端末の外へは送りません。変換はすべて端末の中で行います
- 一度開けば、ネットにつながっていなくても使えます
- 今できること: 時間の切り出し、範囲の切り抜き、コマ数・速さ・大きさ・くり返しの調整、終わりのフェードアウト（これから作るものは [PLAN.md](PLAN.md)）

## ホーム画面への追加（Android版Chrome）

1. 上のURLをChromeで開く
2. 右上に「オフラインOK」と出るのを待つ
3. 右上の「︙」→「ホーム画面に追加」→「インストール」

## 外へ送らない仕組み

- `index.html` の CSP（通信先を制限する設定）で、プログラムからの通信を `connect-src 'none'`、つまり全面禁止にしています。変換を行う裏方（Worker）にも同じ制限がかかります
- 例外は、オフライン係の `sw.js` です。CSP の対象外ですが、このアプリ自身の部品を取りに行くだけで、動画やGIFには触れません

## 中身

| ファイル | 役目 |
|---|---|
| `index.html` `css/style.css` `js/app.js` | 画面と、その動き |
| `js/trim.js` `js/crop.js` `js/stepper.js` | 時間の帯、切り抜きの枠、「−／＋」ボタン |
| `js/messages.js` | 困ったときに出す文 |
| `js/convert.js` | 画面と裏方の橋渡し |
| `js/worker.js` | 裏方。動画から絵を取り出す |
| `js/shrink.js` `js/quantize.js` `js/gif.js` `js/encode.js` | 縮小、減色、GIFの書き出し、全体のまとめ（フェードもここ） |
| `sw.js` | オフライン係 |
| `vendor/mediabunny/` | 動画を読むライブラリ（MPL-2.0、無改変で同梱） |
| `tools/make-icons.py` | アイコンを作る |

**部品を1つでも変えたら、`sw.js` の `VERSION` を新しくしてください。** 変えないと、端末に新しい版が届きません。

## テスト

どちらも ffmpeg が必要です。2つ目は Playwright（ブラウザを自動で動かす道具）も使います。

```
node --test tests/gif.test.mjs
node tests/e2e.mjs
```
