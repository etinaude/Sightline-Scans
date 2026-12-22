<div align="center">

<img src="edit/web/static/favicon.svg" alt="" width="96">

# Sightline Scans

**An open-source, ~£1,000 LiDAR rig and toolkit for scanning places.**<br>
Carry it through a cave, a building or a park, turn the scans into one map, and share it in 3D
on the web.

[![CI](https://github.com/etinaude/Sightline-Scans/actions/workflows/ci.yml/badge.svg)](https://github.com/etinaude/Sightline-Scans/actions/workflows/ci.yml)
[![License: GPL v3](https://img.shields.io/badge/license-GPLv3-3fb6a8)](LICENSE)
[![ROS 2 Jazzy](https://img.shields.io/badge/ROS_2-Jazzy-3fb6a8)](https://docs.ros.org/en/jazzy/)
[![Scan library](https://img.shields.io/badge/scans-caves.etinaude.dev-3fb6a8)](https://caves.etinaude.dev)

<img src="docs/assets/hero.gif" alt="A cave passage filling in with lidar points as the rig moves along it, coloured by height" width="100%">

[**Browse the scans**](https://caves.etinaude.dev) · [Install](#-install) · [Use](#-use) · [Hardware](#-hardware) · [Troubleshooting](#-troubleshooting)

</div>

## What you can scan

- 🦇 **Caves and mines**: passages, chambers and shafts, in the dark and out of GPS
- 🏛️ **Buildings and architecture**: room by room, or the outside
- 🏺 **Ruins and heritage sites**: a record of them as they are today
- 🌳 **Outdoor spaces**: streets, gardens, quarries and woodland
- 🌉 **Structures**: bridges, dams, towers and industrial plant

## The five parts

| Part            | What it does                                                                                                                                   |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 📸 **Scan**     | A Livox Mid-360S lidar on a battery-powered rig records the place as you walk through it. A waterproof button starts and stops it.             |
| 🔘 **Feedback** | A round screen on an ESP32 shows the rig's state: hold still, recording, time left on the SSD, warnings.                                       |
| ⚙️ **Process**  | At home, [GLIM](https://koide3.github.io/glim/) turns each recording into a map and closes its loops; several sessions can be joined into one. |
| ✏️ **Edit**     | A browser editor merges maps, cleans them up, makes walls, levels the floor, and adds the place's type, info, markers and photos.              |
| 🌐 **Publish**  | From the editor, upload a scan to the online library, where anyone can view it in 3D and download it.                                          |

## 🚀 Install

On Ubuntu 24.04 or a derivative (KDE neon, …): a PC, or the rig's single-board computer (NanoPi
M5, Raspberry Pi 4 or 5). Plug the lidar (powered), the button and the display in first, then:

```bash
curl -fsSL https://raw.githubusercontent.com/etinaude/Sightline-Scans/main/install.sh | bash
```

It installs everything into `~/cave-mapping` and `~/livox`, and asks for sudo for what goes into
the system. On a single-board computer it also flashes the display and starts the button and
display at boot. Re-run it to update. Its settings for this computer (the lidar's port, the
button's pins) are in `~/.config/cave-mapping/config`.

If the system isn't on the SSD, mount the SSD at `~/cave_maps`: recordings go there. The rig
won't record onto an SD card or eMMC: if its screen says _SSD not mounted_, check the SSD's cable
(or set `RIG_ALLOW_SD=1` in the settings to record there anyway).

## 🧭 Use

```bash
cd ~/cave-mapping
./run.sh
```

It shows a menu: **1** Scan, **2** Feedback, **3** Process, **4** Edit. Each one also runs directly,
for example `./run.sh process`; `./run.sh --help` lists them.

### 📸 Scan

On the rig, **press the button** to start recording and **hold it for 2 s** to stop (a short
press while recording only shows how, so a knock can't end it); wait for _Saving_ to end
before pulling the battery. On a laptop, choose **Scan** and press Ctrl-C to stop.

- **Hold the rig still for the first 10 s**, then walk slowly.
- Each session goes in `~/cave_maps/livox_<date>_<time>/`. It reaches the disk every 10 s, so a
  power cut loses at most the last 10 s.
- A laptop doesn't sleep while scanning, unless its lid is shut under KDE: set "When laptop lid
  closed" to "Do nothing".

### 🔘 Feedback

<img src="docs/assets/display.png" alt="The display's screens: ready, starting, hold still, recording, saving, error, no signal" width="100%">

Choose **Feedback** to flash the display over USB, show each of its screens, or try the button and
display at your desk (Enter is the button). Wiring, by header pin (3.3 V logic):

| To                        | NanoPi M5 (30-pin)         | Raspberry Pi 4 or 5 (40-pin) |
| ------------------------- | -------------------------- | ---------------------------- |
| The button                | 7 (`GPIO4_A5`) and 9 (GND) | 11 (`GPIO17`) and 9 (GND)    |
| The display's 5 V and GND | 4 and 6                    | 4 and 6                      |
| The display's RX (GPIO20) | 11 (UART8 TX)              | 8 (UART0 TX)                 |

On other boards, set `RIG_BUTTON` and `RIG_SERIAL` in `~/.config/cave-mapping/config`, then run
`sudo systemctl restart cave-rig`.

### ⚙️ Process

Choose **Process**, then pick sessions from the list (newest first) or browse for folders. One
session becomes a map in `<session>_glim/`. Several, picked in the order you scanned them, are
joined into one map: start each session within about 1 m of where the last one ended.

### ✏️ Edit

Choose **Edit** to open the editor at http://localhost:8790. Its Scans page lists the online
library and everything in `~/cave_maps`. Open a scan to view, measure and cut it, or press **+** to
merge several into one. Press `?` in the editor for its keys.

Press ▶ on the timeline to watch a scan being made. With the scanner's path saved, the eye beside it
(`V`) rides along that path: you see the scan from the scanner, looking the way it went, at 1–32×
the speed it was scanned. Drag to look around, and press `Esc` to go back.

In a scan's **Info** tab, name the place and choose **what was scanned** (a cave, a building, an
outdoor space…) and its other tags: visitors to the online library filter by them.

To clean a scan up, open its **Edit** tab. What's about to go turns red before you delete it, and
every step can be undone:

- **Strays**: dust, mist and small floating clumps.
- **Ghosts**: people walking past, and walls drawn twice. Check the red before deleting: it can miss
  some, or take thin things such as railings. It needs the scanner's path, saved with the map.
- **Area**: draw round what to delete. What the height bar or a section hides is left alone.
- **Time**: drag either end of the timeline in, to cut off where a scan went wrong.

Saving never overwrites: it makes a new scan in `~/cave_maps`.

To merge in the terminal instead: `./run.sh edit A/map.pcd B/map.pcd -o ~/cave_maps/survey_1`.

### 🌐 Publish

Sign in as the owner (avatar, top right) and use a scan's **Publish** tab, where you can also pick
the view it opens on. Published scans appear at
**[caves.etinaude.dev](https://caves.etinaude.dev)** with their info and a download button.
Locations are shown to about 1 km unless you choose otherwise, and photos lose their GPS position.
Tick **Publish the raw recordings** to add the sessions' bags, unprocessed, to the download
(zstd-compressed, about half their size: several GB for a long trip).

To run an online library of your own, see
[CONTRIBUTING](.github/CONTRIBUTING.md#your-own-online-library).

## 🔧 Hardware

| Part                                                                                                                 |       ~Cost |
| -------------------------------------------------------------------------------------------------------------------- | ----------: |
| [**Livox Mid-360S**](https://livoxtech.com/mid-360s): 3D LiDAR + IMU                                                 |        £650 |
| [**NanoPi M5**](https://friendlyelec.com/index.php?route=product/product&product_id=309): 8 GB single-board computer |        £100 |
| [**SmallRig VT-05**](https://www.aliexpress.com/item/1005009718570411.html): action tripod with clip                 |         £20 |
| [**SmallRig Dual NP-F**](https://www.aliexpress.com/item/1005009039134404.html): hot-swap battery plate              |         £20 |
| **NP-F970** batteries (Amazon)                                                                                       |         £60 |
| 1 TB SSD (Amazon)                                                                                                    |         £70 |
| [Lens cover](https://www.aliexpress.com/item/1005013069593717.html)                                                  |         £20 |
| [D-tap cable](https://www.aliexpress.com/item/1005006029506887.html)                                                 |         £20 |
| [Waterproof buttons](https://www.aliexpress.com/item/1005009644685488.html)                                          |         £10 |
| ESP32-2424S012: ESP32-C3 with a 1.28" round screen                                                                   |         £10 |
| Cable glands                                                                                                         |          £5 |
| Waterproof case (TBC)                                                                                                |         £30 |
| **Total**                                                                                                            | **~£1,000** |

The lidar takes 9–27 V through Livox's M12 splitter (sold separately), which also breaks out its
Ethernet. One NP-F970 lasts about 6.5 h, and the 1 TB SSD holds about 65 h of recording.

The display slides into the tripod's cold shoe in a 3D-printed holder, in
[`hardware/display-mount/`](hardware/display-mount): print `cover.step` and `body_foot_left.step` or
`body_foot_right.step`, by the side the foot goes, and screw them together with four M2 × 6–10 mm.
It hasn't been printed yet, so print `fit_test_foot.step` first to check it fits the shoe.

## 🩺 Troubleshooting

| Symptom                                   | Fix                                                                                                     |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `No Ethernet link on <port>`              | Power the lidar and plug it in, or set `LIVOX_IFACE` in `~/.config/cave-mapping/config` (`ip -br link`) |
| `No lidar found`                          | Wait a few seconds after power-on. With ufw on: `sudo ufw allow in on <port> from 192.168.1.0/24`       |
| `isn't installed` or `isn't built`        | Re-run `./install.sh`                                                                                   |
| The map smears, or Process makes no map   | Hold the rig still for the first 10 s and walk more slowly; start where there's detail                  |
| The power was cut mid-scan                | Process it as usual: the bag is repaired first, and loses at most its last 10 s                         |
| The display says _SSD not saving_         | Check the SSD and its cable, then record again: some of this recording is lost                          |
| The display says _No signal_              | `feedback/setup.sh --check`, then `journalctl -u cave-rig`; check TX goes to the display's RX           |
| The button does nothing                   | `journalctl -u cave-rig` says why                                                                       |
| _Sign-in isn't allowed from this address_ | Open the editor at `localhost`, not `127.0.0.1`                                                         |

Contributing, development and running your own online library: [CONTRIBUTING](.github/CONTRIBUTING.md).
Security problems: report them [privately](.github/SECURITY.md).

## License

[GPL-3.0](LICENSE)
