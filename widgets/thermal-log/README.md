# Thermal Log

How hot and how hard your PC runs, live and recorded, so you can see how long heavy work lasts and whether a change to the cooling helped.

- **Now**: temperature with a plain word (Cool, Normal, Warm, Hot, Too hot), CPU load and clock speed, the power the chip draws, GPU and RAM. "Throttled" appears when Windows is slowing the CPU down because of heat.
- **Graphs** for 1 hour, 24 hours, 7 days, 30 days and 1 year. The line is the average, the shade goes up to the peak, and the dashed line is your "hot" limit. A gap means the PC was off or asleep. Hover to read a point.
- **Totals** for the range you look at: average, peak, time under heavy load (CPU at 50 % or more) and time over the hot limit (minutes whose average is at or above it).
- **Mark a change** (new thermal pads, a stand, another fan mode) and the widget tells you how many degrees cooler or warmer the PC runs *at the same power*. A plain before/after average would mostly show whether you worked harder that week. It needs 30 minutes of similar work on both sides. Room temperature counts too, so give it a few days.
- **Copy data** puts the shown range on the clipboard as CSV for Excel or Google Sheets.

## Permission

Umbra has no temperature reading of its own, so the widget declares one command, `read-sensors`: Windows PowerShell reading three Windows performance
counters (thermal zone, processor, energy meter) every 5 seconds. It is read-only and needs no administrator rights, driver or network. Umbra shows the exact command
and asks once; until then the widget shows load only. The command keeps running in the background while the widget is on, also behind another tab or a locked screen.

## What the numbers are

- The temperature is the hottest **thermal zone** Windows reports. On most laptops that follows the CPU, but it is a mainboard sensor in 1 °C steps and can read lower than
  the CPU's own sensor in HWiNFO. It is good for trends and comparisons. Some desktops report none, or one that never changes.
- Power is the processor package. Some PCs have no energy meter; then changes are compared at the same CPU load instead.
- Fan speed is not available to Windows without the maker's driver.

## Data

Minutes are kept for 26 hours, hours for 3 months and days for 3 years, in `umbra.store` (under 0.4 MB, saved every 5 minutes). `umbractl data thermal-log log` prints all of it.

## Options

| Option | Default | |
|---|---|---|
| Hot from (°C) | 85 | the dashed line; applies to minutes recorded from then on |
| Warn when hot for (minutes) | 20 | 0 for never; needs **Allow notifications** |
| Remind me after heavy load for (hours) | 4 | 0 for never; needs **Allow notifications** |
