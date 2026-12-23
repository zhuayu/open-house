# Pixel discipline

## Align the whole composition

- Set a shared content edge and gutter for the masthead, headline, media and captions. Use the same grid tracks or spacing tokens for all four. Check the first visible letter and the artwork itself, since transparent image padding can throw off an aligned box.
- Derive adjacent panels from a single grid. Let the layout engine distribute fractional widths so a row of three equal cards fills its container at odd viewport widths. Draw each shared divider once.
- Keep fine rules and type away from a permanently scaled or translated parent. Animate a separate artwork layer when a border or caption needs to stay sharp. At rest, inspect the final composition at its intended display size.

## Keep artwork sharp

- Reserve the image or canvas aspect ratio before loading. Specify a crop anchor when artwork can be clipped. Check that focal points and labels survive both the narrowest layout and the widest crop.
- Size a canvas in CSS pixels and size its drawing buffer to the rounded CSS dimensions times the chosen pixel ratio. Update on resize. When a renderer already manages pixel ratio, let it apply the scale once.
- Inspect at 1× and 2× density and at a width just either side of a breakpoint. Look for hairline gaps, doubled rules, soft text, cropped focus outlines and horizontal overflow. Fix the responsible track, transform or crop before retesting.
