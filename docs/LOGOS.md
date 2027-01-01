# Custom logos

Tap the logo at the top of an asset or account, or on a card under **Sources**, then tap **Change logo** and pick a picture. On a computer you can also drop one there. It changes everywhere at once. **Reset** brings the previous logo back.

- PNG, JPG, WebP or HEIC, including photos from your phone. The browser shrinks the picture first. If it cannot read HEIC, it sends the original file, which may then be up to 5 MB and 13 megapixels.
- WealthView makes it square: photos are cropped around the center, pictures with a transparent background are kept whole.
- It saves the picture as a new file, which removes hidden photo details such as where it was taken.
- It is stored in the database, so every backup includes it.
- A source's logo also appears on its accounts, unless an account has its own.

To add many at once, or before the first start, put files into the `logos/own` folder in your data folder. Name each file after the type of source (`kraken.svg`, `revolutx.webp`) or a word from the name of a fund or share (`muster.svg`). Files can be up to 256 KB, as svg, webp or png.

WealthView uses the first one it finds, in this order: the logo picked in the app, a file in `logos/own`, the one WealthView includes or finds, a letter or symbol.
