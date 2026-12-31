# Seoul Namsan

- Files: `SeoulNamsan-Medium.woff2`, `SeoulNamsan-ExtraBold.woff2`
- Source: Seoul Metropolitan Government, https://www.seoul.go.kr/seoul/font.do
  (package: https://www.seoul.go.kr/upload/seoul/font/seoul_font3.zip)
- Terms on that page: anyone may download and use the fonts free of charge;
  selling, transferring for payment, or redistributing them without permission
  is not allowed. Source credit is required.

Because this repository is public, the font files stay out of git. To add them
to a checkout, download the package and convert `SeoulNamsanM.ttf` and
`SeoulNamsanEB.ttf` to WOFF2 under the two names above, keeping only the 2,350
standard Korean syllables and common symbols. The full fonts are over 1 MB each,
enough to hold up the journey status on a slow connection; these are about 0.1 MB:

    python3 -c "print(''.join(bytes([a,b]).decode('euc-kr','ignore') for a in [*range(0xa1,0xa4),*range(0xb0,0xc9)] for b in range(0xa1,0xff)) + ''.join(map(chr,[*range(32,127),*range(160,256),0x2013,0x2014,0x2026,0x2022])))" > chars.txt
    uvx --from "fonttools[woff]" pyftsubset SeoulNamsanM.ttf --text-file=chars.txt --flavor=woff2 --layout-features='*' --output-file=SeoulNamsan-Medium.woff2
    uvx --from "fonttools[woff]" pyftsubset SeoulNamsanEB.ttf --text-file=chars.txt --flavor=woff2 --layout-features='*' --output-file=SeoulNamsan-ExtraBold.woff2

Rarer syllables use the phone's own Korean font.
Without them the app uses the phone's own Korean font.
