# ArcMenu (modified version)

[![GNOME 45–51](https://img.shields.io/badge/GNOME-45--51-blue.svg)](metadata.json)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](COPYING.GPL3)

A modified version of [ArcMenu](https://gitlab.com/arcmenu/ArcMenu), an application menu for GNOME Shell with many
layouts, search, pinned applications and system shortcuts.

This repository is a published copy. It takes no issues or contributions.

## What is different

- Files, folders, bookmarks and recent files are read in the background: a network folder that does not answer no
  longer freezes the desktop.
- The menu opens and changes category faster, because items that stay displayed are kept.
- Enter opens the top result for the text you typed, also right after typing.
- It keeps working when another extension is switched off, and starts correctly before or after Dash to Panel.
- Other programs cannot open the menu over a password dialog.
- Load Settings shows the commands that a file would add to the menu, and asks first.
- Hovered and selected items use the system's accent color.
- There are no thank-you, donation or release messages.

In a panel it works with this
[modified Dash to Panel](https://github.com/tiagosantosvdl/gnome-shell-extension-dash-to-panel) and with App Icons
Taskbar. It does not recognize the original Dash to Panel.

## Installation

Download the package and `SHA256SUMS` from the
[latest release](https://github.com/tiagosantosvdl/gnome-shell-extension-arcmenu/releases/latest), and check it with
`sha256sum --check --ignore-missing SHA256SUMS`.

- **Debian and Ubuntu:** `sudo apt install ./gnome-shell-extension-arcmenu-tiagosantosvdl_<version>_all.deb`
- **Other distributions:** install the GMenu typelib (`GMenu-3.0`), then run
  `gnome-extensions install gnome-shell-extension-arcmenu-tiagosantosvdl_<version>.zip`

This version uses the settings of the original ArcMenu, so disable the original first. Log out and back in, then run:

```sh
gnome-extensions disable arcmenu@arcmenu.com
gnome-extensions enable arcmenu@tiagosantosvdl.github.io
```

## Use

Open the menu with the Super key or its button. For the settings, right-click the button, or run:

```sh
gnome-extensions prefs arcmenu@tiagosantosvdl.github.io
```

## Build from source

On Debian and Ubuntu:

```sh
sudo apt install git gettext libglib2.0-bin libglib2.0-dev-bin libxml2-utils make python3 dpkg-dev
git clone https://github.com/tiagosantosvdl/gnome-shell-extension-arcmenu.git
cd gnome-shell-extension-arcmenu
make release
```

The packages are written to `dist/`. `make install` installs the extension for your user only.

## Credits and license

ArcMenu is by Andrew Zaech, AndyC, Alexander Rüedlinger and the contributors and translators below. AndyC founded ArcMenu
in 2017 and created its logo and other icons. The ArcMenu layout was inspired by the Zorin OS menu extension, and the code
contains work from GNOME Shell and other extensions.

- Code: GPL-2.0-or-later ([LICENSE](LICENSE)). With the GPLv3 icons below, the extension as a whole is distributed under
  [GPLv3](COPYING.GPL3).
- ArcMenu logo and icons by AndyC: [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
- Category icons from [Ubuntu Yaru](https://github.com/ubuntu/yaru),
  [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), and
  [MoreWaita](https://github.com/somepaulo/MoreWaita), [GPLv3](https://www.gnu.org/licenses/gpl-3.0.en.html).

[NOTICE](NOTICE) lists the authors, the changes and the licenses of the parts.

### Contributors

**@Thomas Ingvarsson** | **@[fishears](https://github.com/fishears)** | **@[JasonLG1979](https://github.com/JasonLG1979)** | **@[itmitica](https://github.com/itmitica)** | **@vikaig** | **@MagneFire**

**@tognee** | **@hlechner** | **@vanillajonathan** | **@epskampie** | **@GnomeBook**

**@[charlesg99](https://github.com/charlesg99)** | **@harshadgavali** | **@O. Giesmann ** | **@aleayr **

**@[JasonLG1979](https://github.com/JasonLG1979)**  | **@[lexruee](https://github.com/lexruee)** | **@aleayr** | **@osmancoskun**

**@Balló György**

**@RunasSudo** | **@innovisus** | **@morgan9e**

**@ymt200120**

-----

### Translators

| Language | Translators |
| ------ | ------ |
| **Belarusian** | **@Latgardi** |
| **Brazilian Portuguese** | **@frnogueira, @Z Bed, @perry.werneck** |
| **Catalan** | **@jordim** |
| **Chinese (Taiwan)** | **@plesry** |
| **Czech** | **@jiri.doubravsky, @panmourovaty, @Amerey ** |
| **Danish** | **@cbsvitzer** |
| **Dutch** | **@Vistaus, @vinno97** |
| **Estonian** | **@rimasx** |
| **Finnish** | **@artnay** |
| **French** | **@Nilvus, @steve.kossouho, @D_PETER** |
| **Georgian** | **@papava.e**|
| **German** | **@Etamuk, @daPhipz, @RaceTheMaSe**|
| **Hebrew** | **@omeritzics** |
| **Hungarian** | **@stevendobay, @Balázs Meskó** |
| **Italian** | **@Vombato, @matguidi, @Nicola C.** |
| **Japanese** | **@Hayao0819, @Umoxfo** |
| **Korean** | **@HyeonWol** |
| **Norwegian** | **@sigbjokj, @sssandum** |
| **Occitan** | **@Mejans, @Quentin** |
| **Polish** | **@alex4401, @Karpfly, @Piotr Strebski, @Adam Lewicki** |
| **Russian** | **@Ivan, @Ser82-png, @innovisus** |
| **Silesian** | **@gkkulik** |
| **Simplified Chinese** | **@skygmin, @doufu3344, @wxtewx, @Anduin2017** |
| **Sinhalese** | **@sayuri, @helabasa** |
| **Slovak** | **@prescott66** |
| **Spanish** | **@juanlucer, @pjunyent, @Sergio, @Luis Zurro** |
| **Swedish** | **@MorganAntonsson** |
| **Turkish** | **@aylinux, @Sabri Ünal** |
| **Ukrainian** | **@vikaig, @Denys Nykula** |

-----

### Distribution icons and trademarks

Legal disclaimer for brand icons and trademarks:

*All brand icons are trademarks of their respective owners. The use of these trademarks does not indicate endorsement of the trademark holder by ArcMenu project, nor vice versa. Please do not use brand logos for any purpose except to represent the company, product, or service to which they refer.*

<details>
<summary><b>Read More...</b></summary>


* **UBUNTU ©** - Ubuntu name and Ubuntu logo is a trademark of Canonical © Ltd.

* **FEDORA ©** - Fedora and the Infinity design logo are trademarks of Red Hat, Inc.

* **DEBIAN ©** - is a registered trademark owned by Software in the Public Interest, Inc. Debian trademark is a registered United States trademark of Software in the Public Interest, Inc., managed by the Debian project.

* **MANJARO ©** - (logo) and name is a trademark of Manjaro GmbH & Co. KG

* **POP_OS! ©** - Name and (logo) is a trademark of system 76 © Inc.

* **ARCH LINUX ©** - The stylized Arch Linux logo are recognised trademarks of Arch Linux, copyright 2002-2017 Judd Vinet and Aaron Griffin

* **SOLUS** - name and logo is Copyright © 2014-2018 by Solus Project

* **KALI LINUX** - logo and name is part of © OffSec Services Limited 2020

* **PUREOS** - name and logo is developed by members of the Purism community

* **RASPBERRY PI** © - Logo and name is part of Raspberry Pi Foundation
UK Registered Charity 1129409

* **Gentoo Authors©** 2001–2020
Gentoo is a trademark of the Gentoo Foundation, Inc.

* **Voyager © Linux**
(name) and (logo)

* **MXLinux©** 2020 -
Linux - is the registered trademark of Linus Torvalds in the U.S. and other countries.

* **Red Hat, Inc.©** Copyright 2020
(name) and (logo)

* **ZORIN OS** - The "Z" logomark is a registered trademark of Zorin Technology Group Ltd. Copyright © 2019 - 2021 Zorin Technology Group Ltd

* **Pardus** - Pardus is a trademark of the TUBITAK ULAKBIM. Copyright © 2003–2023 TUBITAK ULAKBIM

* **NixOS** - The logo is made available under a <a href="https://creativecommons.org/licenses/by/4.0/">CC-BY license</a>. Logo designed by Tim Cuthbertson.


</details>
