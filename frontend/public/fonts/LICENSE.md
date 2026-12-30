# Seoul Namsan

- Files: `SeoulNamsan-Medium.woff2`, `SeoulNamsan-ExtraBold.woff2`
- Source: Seoul Metropolitan Government, https://www.seoul.go.kr/seoul/font.do
  (package: https://www.seoul.go.kr/upload/seoul/font/seoul_font3.zip)
- Terms on that page: anyone may download and use the fonts free of charge;
  selling, transferring for payment, or redistributing them without permission
  is not allowed. Source credit is required.

Because this repository is public, the font files stay out of git. To add them
to a checkout, download the package and convert `SeoulNamsanM.ttf` and
`SeoulNamsanEB.ttf` to WOFF2 under the two names above:

    uvx --from "fonttools[woff]" fonttools ttLib.woff2 compress -o SeoulNamsan-Medium.woff2 SeoulNamsanM.ttf
    uvx --from "fonttools[woff]" fonttools ttLib.woff2 compress -o SeoulNamsan-ExtraBold.woff2 SeoulNamsanEB.ttf

Without them the app uses the phone's own Korean font.
