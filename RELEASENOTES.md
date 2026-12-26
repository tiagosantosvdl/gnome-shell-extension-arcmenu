<b><span size="large">v90</span></b>

- No changes in the menu since version 87.
- First version that is also published on GitHub.

<b><span size="large">v89</span></b>

- No changes in the menu since version 87.

<b><span size="large">v88</span></b>

- No changes in the menu since version 87.

<b><span size="large">v87</span></b>

- The desktop no longer freezes when a folder in the menu is on a network that does not answer, or when the list of recent files or the desktop folder is slow to read.
- A shortcut to a folder opens a folder that was created or mounted after login.
- In the Raven and Unity layouts, a shortcut to a folder looks like the other shortcuts in its grid.

<b><span size="large">v86</span></b>

- Another program can no longer open the menu over a password dialog, where the menu would receive the password.
- Load Settings lists the commands that a file would add to the menu, and loads the file only after you agree.

<b><span size="large">v85</span></b>

- The menu opens and changes category faster: items that stay displayed are kept instead of being removed and added again.
- An application that is listed twice in a category is shown once.
- The Tab key follows the displayed order after pinned apps are moved.
- Pinned apps that changed while the menu was closed no longer slide into place when it opens.
- In the Eleven, Raven and Unity layouts, the arrow keys start at the first application.
- When a search finds nothing, the arrow keys no longer start at an item that is not displayed.
- In the Pop layout, the letter headings stay correct after applications are installed or removed.

<b><span size="large">v84</span></b>

- Applying a theme in the preferences no longer switches to the first theme in the list, and saving a theme keeps it selected.
- Colors that match no theme are shown as "Custom" instead of as another theme.
- Opening the preferences no longer changes settings.
- Reset buttons restore the defaults, including those set by an administrator.
- Theme names with "&amp;" or "&lt;" are shown correctly.
- Theme files with numbers as values are loaded, and incomplete themes are left out instead of breaking the theme pages.
- The hotkey field checks for conflicts with other shortcuts.
- Shortcuts without a title show their application, command or folder name.
- Files and bookmarks whose names are not valid UTF-8 are shown and open; one such name no longer empties the recent files or the search results.
- A forced menu position stays in place when the menu is rebuilt.
- Changing the layout together with another setting updates the standalone runner too, and builds the menu of each panel once.
- An interruption while a pinned app moves into or out of a folder no longer loses the app.
- Applications installed while the "recently installed" badges are off are no longer marked as new when the badges are turned on.
- Bookmarks appear as soon as the first one is added.
- Choosing an open window that was closed in the meantime does nothing.
- In the Pop layout, reordering folders keeps the folders whose applications are not installed, and a folder's dialog closes with the folder.
- App context menus and unused menu items are released.

<b><span size="large">v83</span></b>

- With Dash to Panel, the ArcMenu button, Super key and toggle keep working after another extension is turned off.
- Pressing Enter right after typing opens the top result for the text typed.
- Results for earlier search text no longer replace newer results.
- Application changes made while the menu is open appear the next time it opens.
- Hovering a "New" badge and installing an application no longer rebuild the whole menu.
- Settings updates that change no value no longer rebuild the menu or restyle the desktop.
- Menu position, tooltips and the fullscreen check follow monitor changes.
- Turning ArcMenu off puts back the Super key without storing the default in the user's settings; a default stored by earlier versions follows the system default again.
- Super no longer opens the menu over password prompts and other system dialogs.
- Removing a pinned app or ejecting a device from the menu no longer breaks keyboard navigation.
- Cancelling a drag with Esc removes the drop highlight.
- In the Pop layout, installing an application no longer clears the search text.
- A network location or volume that needs mounting opens after the password is entered.
- Locking the screen no longer rebuilds the menu.
- Preferences no longer overwrite folder changes made in the menu.
- The recent-files search looks up only files whose names match and reads the history only when it changed.
- Building the menu reads each setting and the icon theme once.

<b><span size="large">v82</span></b>

- Bookmarks are read in the background: a bookmark on an unresponsive network location no longer freezes GNOME Shell.
- Pinned apps: moving, grouping, renaming and removing apps and folders changes the right entry when some pinned apps are not installed, and reordering keeps the entries of apps that are not installed.
- Opening the menu no longer leaves unused items and menus behind each time.
- Recent files are listed newest first, removing one keeps files other applications added meanwhile, and web addresses are no longer fetched.
- Mounting a network location from the menu asks for a password when needed and reports failures.
- The Super key setting is restored when the session ends.
- Hiding the overview at startup works together with Dash to Panel and is undone when ArcMenu is turned off.
- Custom theme colors that are not valid colors fall back to the defaults.
- Load and Save Settings in Preferences report errors; a failed save keeps the existing file.
- If ArcMenu fails to start, it no longer leaves parts of itself running.
- Tooltips show names that contain markup characters correctly.
- Release packages are reproducible and are published only from protected tags.

<b><span size="large">v81</span></b>

- Ending the session no longer logs "already disposed" errors: at shutdown the custom stylesheet's temporary file is deleted without unloading it from the theme, which restyled actors GNOME Shell had already destroyed.

<b><span size="large">v80</span></b>

- Hovered, focused, selected and pressed menu items and buttons use the system accent color.
- The drag-and-drop highlight uses the system accent color.
- A custom menu theme (Override ArcMenu theme) keeps its own colors.

<b><span size="large">v79</span></b>

- New extension UUID and Debian package name; the Dash to Panel integration follows that of the modified Dash to Panel.
- The release version is the integer extension version; releases contain only the Debian package.

<b><span size="large">v70.0.5</span></b>

- Add automatic builds and tagged ZIP/Debian releases.

<b><span size="large">v70.0.4</span></b>

- Add automatic builds and tagged ZIP/Debian releases.

<b><span size="large">v70.0.3</span></b>

- Remove thank-you, donation, and update notifications.
- Remove the update notification toggle from Preferences.

<b><span size="large">v70.0.2</span></b>

- Fix startup failure while Dash to Panel is still creating its panels.
- Clean up controllers and hotkeys when menu initialization fails.
- Guard menu toggling until the menu layout is ready.

<b><span size="large">v70.0</span></b>

- Add GNOME 51 support.
- Standardize menu item icon sizes and support integer-based custom sizing.
    - Use standard icon sizes (16px, 24px, 32px, etc.) as defaults.
    - Allow custom integer values for menu item icon size settings.
- Add an Icon Style option for button icons.
- Add Bucket Jump List for grouped All Apps views.
- ArcMenu Layout: Add "Max Frequent Apps" option for the "Frequent Apps" default view.
- Improve the behavior of Max Frequent Apps filtering.
- Settings: Fix a rendering issue affecting a few bundled menu icons.
- Settings: Fix a bug that caused the icon chooser dialog to fail to open.
