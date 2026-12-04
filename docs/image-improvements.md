# 画像と読みやすさの改善

状態：ユーザーの希望により、このデザイン変更は取り消し。サイト表示は直前の版へ復元済み。以下は採用を取り消した変更の記録であり、生成した2点の画像は未使用の候補素材として保存している。

2026年12月4日。組み込み image_gen で背景素材を生成し、public/assets/festival-garden-wide-v5.png に保存。

## 変更点

- 横長の星と花の背景を追加。既存のキャラクター画像は維持。
- 固定配置とはみ出し指定をやめ、見出しとキャラクターをレスポンシブな領域に分離。
- 見出しをHTMLテキストにし、本文の背景を不透明にして可読性を改善。
- 企画・詳細・キャラクター画像は全体が見える contain 表示へ変更。
- スマホの企画一覧を1列にし、本文を16pxに拡大。
- 大きくなりすぎていたSVGアイコンの標準寸法を追加。

## 生成プロンプト

Create one wide landscape website hero background, approximately 3:2, for a Japanese university festival themed searching for star flowers. Use the supplied image strictly as a STYLE REFERENCE: luminous storybook fantasy illustration, emerald green and gold banners, ivory stone campus-castle, small white and pink flowers, compass stars, bright soft blue sky. New composition, not a crop. Castle buildings occupy the distant outer left and right thirds, a welcoming garden path below. The middle 55 percent and upper-middle should be calm pale ivory-blue sky with very little detail so real HTML headings and existing mascot cutouts can be placed legibly on top. Keep all major architectural silhouettes comfortably inside the canvas with generous safe margins. No text, no lettering, no logos, no characters, no buttons, no UI panels, no map. Avoid dense floral frames and avoid strong highlights behind the central content. Polished detailed hand-painted anime storybook illustration, consistent with reference.

参考画像は public/assets/festival-garden.webp。元画像は上書きしていない。新しい背景は装飾用であり、実在するキャンパスや会場図を表すものではない。

## ステージ画像の補完

public/assets/stage-preview-v5.png を組み込み image_gen で生成。既存の stage-preview.webp は端に切れた装飾が残る小さな画像だったため、キャラクター全身が入る文字なしの構図へ再制作した。元ファイルは維持し、表示時に新版を参照する。

生成プロンプト： Edit the reference stage illustration into a clean complete 3:2 landscape website event image. Preserve the two exact mascots: left Asteru the cute white-and-green furry adventurer with emerald pointed hat, gold compass and flower ornament, green cape and brown satchel; right Pirika the small white-and-green bird with leafy crown, spread wings, green scarf, brown satchel and luminous star flower. Both cheerful, full bodies visible, all ears/hat/wings/feet within canvas with at least 8 percent margin. Background is a magical university festival stage, blue-purple lighting, golden hanging stars, soft emerald accents, celebratory but uncluttered. Match the richly detailed polished storybook-anime style. Remove all text, labels, pink badge, white outer border and stray clipped decorations from the original. Produce a seamless finished artwork extending to all four edges. No lettering, no logos, no collage panels, no partial characters at edges.
