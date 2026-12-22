---
name: agflow
description: Web panel for steering coding agents, set as construction-site safety signage.
colors:
  plate: "#F1F3F3"
  plate-shade: "#E2E5E6"
  rule: "#C3C8CA"
  graphite: "#1D1F21"
  graphite-soft: "#4A4D50"
  sign-white: "#FFFFFF"
  safe-green: "#00894F"
  safe-green-ink: "#006B3C"
  warning-yellow: "#F5C400"
  mandatory-blue: "#0067A6"
  mandatory-blue-deep: "#00527F"
  mandatory-ink: "#E3EEF6"
  prohibition-red: "#C8102E"
typography:
  wordmark:
    fontFamily: "Barlow Condensed, Barlow, system-ui, sans-serif"
    fontSize: "1.6rem"
    fontWeight: 700
    lineHeight: 1
    letterSpacing: "-0.025em"
  headline:
    fontFamily: "Barlow Condensed, Barlow, system-ui, sans-serif"
    fontSize: "1.7rem"
    fontWeight: 700
    lineHeight: 1.05
    letterSpacing: "0.02em"
  title:
    fontFamily: "Barlow Condensed, Barlow, system-ui, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 700
    lineHeight: 1.05
    letterSpacing: "0.02em"
  button:
    fontFamily: "Barlow Condensed, Barlow, system-ui, sans-serif"
    fontSize: "1.15rem"
    fontWeight: 700
    lineHeight: 1.05
    letterSpacing: "0.03em"
  label:
    fontFamily: "Barlow Condensed, Barlow, system-ui, sans-serif"
    fontSize: "0.95rem"
    fontWeight: 700
    lineHeight: 1.05
    letterSpacing: "0.02em"
  name:
    fontFamily: "Barlow, system-ui, sans-serif"
    fontSize: "1.05rem"
    fontWeight: 700
    lineHeight: 1.45
  body:
    fontFamily: "Barlow, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.45
    fontFeature: "tnum"
  meta:
    fontFamily: "Barlow, system-ui, sans-serif"
    fontSize: "0.8rem"
    fontWeight: 400
    lineHeight: 1.45
  mono:
    fontFamily: "JetBrains Mono, ui-monospace, monospace"
    fontSize: "0.85rem"
    fontWeight: 400
    lineHeight: 1.6
rounded:
  none: "0px"
spacing:
  seam: "2px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
components:
  button-ink:
    backgroundColor: "{colors.graphite}"
    textColor: "{colors.plate}"
    typography: "{typography.button}"
    rounded: "{rounded.none}"
    padding: "0 1.1rem"
    height: "3rem"
  button-ink-hover:
    backgroundColor: "#000000"
  button-line:
    backgroundColor: "transparent"
    textColor: "{colors.graphite}"
    typography: "{typography.button}"
    rounded: "{rounded.none}"
    padding: "0 1.1rem"
    height: "3rem"
  button-line-hover:
    backgroundColor: "{colors.plate-shade}"
  button-approve:
    backgroundColor: "{colors.sign-white}"
    textColor: "{colors.mandatory-blue}"
    typography: "{typography.button}"
    rounded: "{rounded.none}"
    height: "3rem"
  button-approve-hover:
    backgroundColor: "{colors.mandatory-ink}"
  button-deny:
    backgroundColor: "{colors.mandatory-blue}"
    textColor: "{colors.sign-white}"
    typography: "{typography.button}"
    rounded: "{rounded.none}"
    height: "3rem"
  button-deny-hover:
    backgroundColor: "{colors.mandatory-blue-deep}"
  button-stop:
    backgroundColor: "{colors.prohibition-red}"
    textColor: "{colors.sign-white}"
    typography: "{typography.button}"
    rounded: "{rounded.none}"
    height: "3rem"
  button-stop-hover:
    backgroundColor: "#A50D26"
  field:
    backgroundColor: "{colors.sign-white}"
    textColor: "{colors.graphite}"
    typography: "{typography.body}"
    rounded: "{rounded.none}"
    padding: "0.6rem 0.8rem"
    height: "3rem"
  plate:
    backgroundColor: "{colors.plate}"
    textColor: "{colors.graphite}"
    rounded: "{rounded.none}"
    padding: "10px 12px"
  plate-hover:
    backgroundColor: "{colors.plate-shade}"
  mandatory-plate:
    backgroundColor: "{colors.mandatory-blue}"
    textColor: "{colors.sign-white}"
    typography: "{typography.headline}"
    rounded: "{rounded.none}"
    padding: "12px 16px"
  top-bar:
    backgroundColor: "{colors.graphite}"
    textColor: "{colors.plate}"
    height: "3.5rem"
  gauge-track:
    backgroundColor: "{colors.sign-white}"
    height: "0.75rem"
  gauge-fill:
    backgroundColor: "{colors.graphite}"
  gauge-fill-low:
    backgroundColor: "{colors.warning-yellow}"
  gauge-fill-critical:
    backgroundColor: "{colors.prohibition-red}"
---

# Design System: agflow

## Overview

**Creative North Star: "The Site Signboard"**

The panel reads like the signboard at a construction site gate: white aluminium plates bolted to a graphite frame, each one carrying a pictogram and a short condensed uppercase label. Agent state is spoken in the ISO 7010 / NCh 1411 safety colour code, and only in it. Blue is a mandatory action (your approval), green a safe condition (running), yellow a warning, red a prohibition (failed). A plate with no real state stays graphite on aluminium. The point is that one glance answers "does anything wait on me?", and that colour can be trusted to mean state every time.

Density is operational, not decorative. Plates stack with 8px gaps, labels are terse, and the first thing on the home screen is the blue mandatory plate when anything is pending. The system is flat, square and framed: thick graphite rules do the work that shadows and radii do elsewhere. Spanish and English share every layout; nothing depends on label length beyond truncation.

The world rejects the dark developer-tool sidebar dashboard. Graphite is the frame (top bar, the login header, the "you" bubble in a session), never the ground.

**Key Characteristics:**
- Cool aluminium ground (plate) under graphite type, with graphite as the frame colour.
- Four safety colours, each bound to one agent state, appearing only where that state exists.
- Pictograms keep their ISO shapes: circle = mandatory, triangle = warning, square = safe, ringed slash = prohibited.
- Square corners everywhere; 3px plate frames, 2px control frames.
- Condensed uppercase Barlow for sign labels, mixed-case Barlow for content, JetBrains Mono for commands and paths.
- No shadows, no gradients except the hazard band.

## Colors

A cool neutral signboard with four regulated safety colours held in reserve for state.

### Primary
- **Mandatory Blue** (mandatory-blue): the colour of "this needs you". The pending-permissions plate, the Approve/Deny pair, a waiting session's frame and label, the session state strip while waiting, the text caret in fields. It is the loudest thing on screen because it is the only thing that asks for action.
- **Mandatory Blue Deep** (mandatory-blue-deep): the seams between cards inside the mandatory plate (2px gaps showing through), the divider above Approve/Deny, Deny's hover.
- **Mandatory Ink** (mandatory-ink): secondary text set on blue (timestamps, the session link, "Always approve") and Approve's hover.

### Secondary
- **Safe Green** (safe-green): the pictogram colour of a safe condition (square sign with a play or check mark) and the completed-tool dot.
- **Safe Green Ink** (safe-green-ink): the same state where it carries text: the running label, the running state strip, a completed tool kind, an approved outcome, and the armed second tap of Run. #006B3C holds 5.95:1 on the plate and 6.63:1 under white.
- **Warning Yellow** (warning-yellow): the warning triangle, a quota pool under 30 %, the yellow half of the hazard band, text selection, and the focus ring on graphite.
- **Prohibition Red** (prohibition-red): failed sessions (frame, label, state strip), errors, denied outcomes, Stop while an agent works, and a quota pool under 10 %.

### Neutral
- **White Aluminium** (plate): the page ground and every plate's face.
- **Plate in Shade** (plate-shade): hover on plates and line buttons, the idle/starting/closed state strip, inline code.
- **Rule Grey** (rule): hairline separators such as the end-of-turn rule in a session.
- **Graphite** (graphite): all primary type, every frame, the top bar, ink buttons, healthy gauge fills, the user's own messages.
- **Graphite Soft** (graphite-soft): secondary text (model, path, timestamps), closed-state pictograms, chevrons.
- **Sign White** (sign-white): pictogram fields, text inputs, code blocks, inline notices, and the Approve button. It sits one step brighter than the plate so inputs and pictogram fields read as inset panels.

### Named Rules
**The Colour-Is-State Rule.** A safety colour appears only where its agent state exists right now. No accent fills, no brand-coloured links, no decorative green. If nothing is pending, nothing on the screen is blue.

**The Hazard Reserve Rule.** The black-yellow 45° hazard band marks failure and blocked states only: a failed session plate or strip, a locked-out login. It is never a decorative divider.

**The Graphite Gauge Rule.** A healthy quota gauge fills in graphite, not green. Green means an agent is running; quota only earns colour when it turns low (yellow) or critical (red).

## Typography

**Display Font:** Barlow Condensed 700 (with Barlow, system-ui)
**Body Font:** Barlow 400/700 (with system-ui)
**Label/Mono Font:** JetBrains Mono (with ui-monospace)

**Character:** Barlow Condensed is highway-and-site lettering: narrow, upright, legible at distance, and it carries every sign label. Barlow carries content in the same family so names and prose sit quietly under the signs. JetBrains Mono marks anything the agent will literally execute or touch. All three are self-hosted (latin and latin-ext subsets). Numerals are tabular across the body.

### Hierarchy
- **Wordmark** (700, 1.6rem in the top bar, 3.2rem on login, tight tracking, lowercase): "agflow" only.
- **Headline** (700, 1.7rem, uppercase): the mandatory plate's heading and its count; the login title at 1.9rem.
- **Title** (700, 1.5rem, uppercase): section headings (sessions, quota, projects, tickets). The "Recent" heading drops to 1.2rem in graphite soft.
- **Button** (700, 1.15rem, uppercase, 0.03em): every button label.
- **Label** (700, 0.95rem, uppercase): session state labels, request and tool kind labels, quota pool names (1.05rem), the folded "thinking" summary.
- **Name** (Barlow 700, 1.05rem): the project/session name on a plate.
- **Body** (Barlow 400, 1rem, 1.45): content; agent prose in a session runs at 1.02rem, 1.625 line height, held to 68ch.
- **Meta** (Barlow 400, 0.8–0.88rem, graphite soft): role and model lines, timestamps, hints.
- **Mono** (JetBrains Mono, 0.78–0.85rem): commands in permission requests, tool titles, code blocks, filesystem paths.

### Named Rules
**The Sign Voice Rule.** Condensed uppercase is for sign labels: headings, state, kind, buttons. Content (names, prose, model lines) stays mixed-case Barlow, and anything executable or a path is mono. Never set a sentence in the sign voice.

## Layout

A single column on phones, a main column plus a 22rem side column from 1024px. The home and project screens sit in a 72rem container; a session narrows to 48rem; settings to 36rem; login to 24rem. Gutters are 12px on phones and 16px from 640px. Plates stack at 8px; sections separate at 24px with a title 8px above their content. Touch targets are at least 44px (top bar icons are 44px squares, buttons and fields 48px tall, project rows 56px).

On phones the first pending request's Approve/Deny pair docks to the bottom edge, full width, above the safe-area inset, and the page gains bottom padding while it is docked. The session composer is likewise fixed to the bottom on every width, with the state strip sticky directly under the top bar. Quota pools sit three-across between 640px and 1024px and stack in the side column above it. Text-heavy rows truncate rather than wrap, except the session plate's meta line, which wraps on phones so the model stays readable; on phones the provider name and the long "waiting for your approval" label give way to shorter forms.

## Elevation & Depth

None. The system is flat: no box shadows anywhere. Depth is a frame and a tone step. Plates are separated from the ground by 3px graphite rules; inputs and pictogram fields read as inset because they are sign white against the aluminium plate; hover is a step down to plate in shade. Overlapping layers (top bar, state strip, docked answer bar, composer) are separated by a solid 2–3px graphite rule, never a shadow or blur.

### Named Rules
**The Bolted Flat Rule.** Surfaces are flat panels fixed to the frame. Separation comes from a graphite rule or a tone step, never from a shadow, blur, or lift on hover. Pressing a button moves it down 1px, the only motion that suggests depth.

## Shapes

Square corners everywhere (0px radius), including fields and selects. The only curves and angles are the pictograms themselves, which keep their regulated ISO 7010 silhouettes: a filled blue circle with a white exclamation for mandatory, a yellow triangle with a graphite border for warning, a green square for safe (play mark) and done (check), a red ring and slash on white for prohibited, and graphite-outline squares for idle (pause bars) and closed (dash).

Frames come in two gauges. Plates (session plates, quota gauges, the project list, ticket plates, the "nothing pending" plate) carry a 3px graphite frame. Controls and inline blocks (buttons, fields, the language switch, code blocks, notices, the mandatory plate's outer frame, quota gauge tracks) carry 2px. A state recolours the frame of a plate without changing its gauge: blue while waiting, red when failed.

Interface icons are a separate family from the signs: 24-unit grid, 2.4 stroke, square caps, mitred joins, drawn inline as SVG.

### Named Rules
**The Two Gauges Rule.** 3px frames a plate that stands for a thing (a session, a pool, a project, a ticket); 2px frames a control or an inline note. No other border weights, no radius.

## Components

### Buttons
Blunt, labelled, and big enough for a thumb.
- **Shape:** square (0px), 3rem tall, 1.1rem side padding, 2px frame in the current colour, icon then label with 0.5rem gap.
- **Ink (primary):** graphite fill, aluminium label; hover goes to pure black. Used for Send, Ask, Run, Sign in.
- **Line (secondary):** transparent fill, graphite label and frame; hover fills plate in shade. Used for Plan, Log out, Push off.
- **Approve / Deny:** a two-column pair at the foot of a permission card, 2px blue-deep seam between. Approve is sign white with a blue label (hover mandatory ink); Deny is blue with a white label (hover blue deep). "Always approve" sits below as an underlined text link in mandatory ink.
- **Stop:** red fill, white label, hover #A50D26; replaces Send while an agent works.
- **Armed Run:** the first tap on Run turns the button green with a confirm label; the second tap starts the run; blur disarms it.
- **Press / Disabled / Focus:** press moves down 1px over 120ms ease-out; disabled drops to 45 % opacity; focus is a 3px graphite outline at 2px offset (yellow on graphite surfaces). On phones, icon buttons in the composer hide their label to screen readers only.

### Chips
- **Kind chip:** a request kind ("Command", "Edit") set in the sign voice at 0.85rem, blue on a sign-white patch inside the mandatory plate. It is real data about the request, not a section marker.

### Cards / Containers
- **Corner Style:** square (0px).
- **Background:** plate, hover plate in shade; inset blocks in sign white.
- **Shadow Strategy:** none (see Elevation & Depth).
- **Border:** 3px graphite for plates, 2px for inline blocks (see Shapes).
- **Internal Padding:** 10px vertical, 12px horizontal on plates; 12px on notices.

### Inputs / Fields
- **Style:** sign white, 2px graphite frame, square, 3rem minimum height, 0.6rem 0.8rem padding; placeholder in #6B6E70; caret in mandatory blue.
- **Focus:** the global 3px graphite outline, pulled flush (0 offset) on fields.
- **Error:** a red-framed notice with the prohibition sign below or above the field; a lockout adds the hazard band.
- **Language switch:** a 2px-framed two-up segmented control; the selected half is graphite with an aluminium label.

### Navigation
- **Top bar:** graphite, 3.5rem, sticky, padded for the safe-area inset. Left: the lowercase wordmark (home) or a 44px back square. Centre: the screen title in the sign voice at 1.25rem with a 0.8rem subtitle in #B8BCBE. Right: contextual 44px icon squares and settings. Hover on icon squares is black.
- **State strip:** directly under the top bar in a session, 2.75rem tall, filled in the session's state colour (plate in shade when neutral), the sign on a white patch, the state label, and three pulsing white squares while running. Failed adds the hazard band along its top edge.

### Session Plate (signature)
A combination sign: a 3.5rem sign-white pictogram field on the left, divided from the text panel by the plate's own 3px frame, then the name, a meta line of role, provider and model, and on the right the state label in its safety colour over a relative timestamp, ending in a chevron. Waiting recolours the frame blue; failed recolours it red and lays the hazard band across the top; closed fades the plate to 75 % opacity.

**The Combination Sign Rule.** A thing with a state is drawn as a combination sign: pictogram in its own white field, text panel beside it, one frame around both. The pictogram and the label always agree.

### Mandatory Plate (signature)
The home screen's first block when anything is pending: a blue band with the white-inverted mandatory sign, "Your approval" and the count in the headline voice, then one permission card per request separated by 2px blue-deep seams. Each card shows the session link, the time, the kind chip and the command in mono. When nothing is pending, it is replaced by a 3px plate with the green done sign.

**The Thumb Dock Rule.** On phones the first pending answer is never scrolled away: its Approve/Deny pair docks to the bottom edge with a 3px graphite rule above it.

### Quota Gauge
One 3px plate per pool (all three always shown; a pool with no reading says so in meta text). Pool name in the label voice, then a 5-hour and a weekly row: bold percentage, "resets in" in graphite soft, and a 0.75rem bar with a 2px frame on sign white. Fill follows the Graphite Gauge Rule; a warning or prohibition sign appears beside the pool name when its lowest row is low. Width changes ease over 500ms.

### Session Timeline
Your messages are graphite blocks with aluminium text, right-aligned at up to 75–88 % width. Agent prose is unframed body text. Tool steps are one line: a 10px status square (green done, red failed, graphite-soft outline pending), the kind in the label voice, the title in mono. Resolved permissions collapse to a sign-white block with the outcome sign and label. Turn ends are a 2px rule-grey line broken by a label.

### App Icon and Shipping Rasters
The app icon is a sign-white square plate on a graphite field carrying a graphite arrow. `app/web/public/icon.svg` is authored SVG; `icon-192.png`, `icon-512.png`, `icon-maskable-512.png` and `badge.png` are rendered from authored SVG with rsvg-convert. No generated imagery is used anywhere in the panel.

## Do's and Don'ts

### Do:
- **Do** bind every safety colour to an agent state: blue = waiting on you, green = running/done, yellow = warning or low quota, red = failed, denied or critical.
- **Do** draw stateful things as combination signs: pictogram in a sign-white field, text panel beside it, one 3px frame.
- **Do** keep pictograms in their ISO 7010 shapes: circle mandatory, triangle warning, square safe, ringed slash prohibited.
- **Do** use square corners and the two frame gauges (3px plates, 2px controls).
- **Do** set sign labels in Barlow Condensed 700 uppercase, content in Barlow, commands and paths in JetBrains Mono.
- **Do** keep touch targets at 44px or more and dock the first Approve/Deny pair to the bottom edge on phones.
- **Do** ship interface icons as inline SVG on the 24 grid with a 2.4 square-capped stroke.

### Don't:
- **Don't** turn the panel into a dark developer-tool sidebar dashboard; graphite is the frame, aluminium is the ground.
- **Don't** use a safety colour as an accent, brand colour, link colour or decoration.
- **Don't** use the hazard band anywhere but failed or blocked states.
- **Don't** fill a healthy quota gauge in green.
- **Don't** add shadows, blur, gradients (other than the hazard band) or border radius.
- **Don't** set text in safe-green (#00894F, 4.0:1 on the plate) or white on it; text and text-bearing surfaces use safe-green-ink.
- **Don't** set sentences or content in the condensed uppercase sign voice.
