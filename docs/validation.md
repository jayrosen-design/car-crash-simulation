# The barrier crash against real crash tests

How close is the simulator's 56 km/h (35 mph) full-width rigid-barrier crash to a real one? This page compares three of its cars with public crash tests by the US National Highway Traffic Safety Administration (NHTSA).

**In short:** 10 of 24 comparisons fall within the scatter of real tests, 14 don't.

- **The Lexus** gets crush, average deceleration, time to standstill and rebound right. Its peak deceleration is 42% too high.
- **The Mustang** gets crush, peak and rebound right, but takes 15% too long to stop.
- **The Crown Victoria** misses on everything except the pulse's overall strength.
- **The shape of the pulse is wrong for all three.** The model hits too hard in the first 10 ms and then swings up and down more than a real car.

The simulator stays **a teaching model, not a validated one**.

![Cabin deceleration in the tests and in the simulator](validation-pulses.svg)

`node tools/validate-check.js` repeats the comparison in about 10–20 seconds and prints every number below. `--plot` redraws the picture.

## Results

Test values are from the sensors' recordings, model values from the app's own set-up (standard stiffness, realistic damage, 56 km/h). "Within" is the tolerance, explained under [Method](#method).

| | Within | Lexus RX 350: tests / model | Mustang: test / model | Crown Victoria: test / model |
|---|---|---|---|---|
| Crush (cabin travel to standstill), mm | ±18.3% | 651 / 536 (−17.7%) | 704 / 685 (−2.7%) | 881 / 679 (**−23.0%**) |
| Peak deceleration, g | ±29.4% | 48.5 / 69.1 (**+42.4%**) | 46.2 / 35.5 (−23.2%) | 30.0 / 53.2 (**+77.0%**) |
| Average deceleration to standstill, g | ±11.0% | 24.6 / 25.4 (+3.2%) | 20.8 / 18.2 (**−12.2%**) | 17.0 / 15.0 (**−11.4%**) |
| Time to zero velocity, ms | ±10.2% | 64.7 / 63.0 (−2.6%) | 76.4 / 87.8 (**+14.9%**) | 94.0 / 106.6 (**+13.4%**) |
| Rebound speed, km/h | ±2.5 | 8.1 / 8.6 (+0.5) | 8.2 / 6.5 (−1.7) | 11.5 / 4.4 (**−7.2**) |
| Shape: magnitude, % | ±16.2 | +14.3 | −10.8 | +2.1 |
| Shape: phase, % | 11.0 | **20.1** | **19.2** | **27.3** |
| Shape: scatter, % of the peak | 16.2 | **27.1** | **21.5** | **43.2** |

**Bold: outside the tolerance.** The speed change (Δv) is the impact speed plus the rebound. Average deceleration and time to zero velocity are two views of the same thing, so they agree or miss together.

For information, not judged:

| | Lexus | Mustang | Crown Victoria |
|---|---|---|---|
| Average over the first 10 ms, test / model, g | 10.1 / 31.0 | 4.7 / 19.3 | 2.8 / 30.6 |
| Time of the peak, test / model, ms | 46 / 42 | 65 / 8 | 77 / 7 |
| Mass, test (with dummies and equipment) / model, kg | 2,176 / 1,950 | 1,764 / 1,890 | 2,013 / 1,870 |
| Model at the test's mass: crush, peak, time to zero | 568 mm, 65.6 g, 67 ms | 649 mm, 37.7 g, 84 ms | 730 mm, 50.0 g, 109 ms |
| Car shorter after the test (centreline) / model's front face pushed back for good, mm | 484 and 482 / 559 | 594 / 642 | 519 / 634 |

## What agrees and what doesn't

- **The broad result is right for the Lexus and the Mustang.** How far the car crushes and how hard it bounces back are within what two real tests of one car differ by. The Lexus's crush only just is: 17.7% low against a limit of 18.3%.
- **The front is too stiff at first touch.** In the first 10 ms the model's cabin slows three to eleven times as hard as the real one. The likely reason: a real car starts with soft parts (bumper cover, foam, crush cans), while the lattice's whole front face meets the wall at once, as strong as the structure behind it.
- **The pulse rings.** Real pulses build up to a peak late in the crash. The model's drops to about zero after its first blow and swings back, most of all in the Lexus.
- **A simple curve does better on shape.** A plain half-sine fitted to each test's stopping time and rebound scores 8–12% on phase and 13–14% on scatter, closer than the model for all three cars.
- **The Crown Victoria is the weakest.** Its front stiffness was set by hand, not from a crash test.
- **Mass isn't the cause.** At the tests' own masses the same faults remain.

### What was tried

Changes to a copy of the solver, to find the cause. None is in the app:

| Change | Outcome |
|---|---|
| Lattice 2× and 3× finer | The first blow stays (Crown Victoria: 53, 57 and 52 g) and so does the ringing. It isn't a matter of resolution. |
| 2.5× and 5× the structural damping | Still 15 and 14 misses. Crush falls well short (Lexus −24% and −28%). |
| Front end softer at the nose, stiffer at the firewall | The first blow drops by a third to a half, but the Lexus's peak rises further and, in the softest version, the Mustang crushes over 900 mm. |
| Steel that hardens as it bends, with a front 20% softer | The best so far for the Lexus: peak 55 g (within the tolerance), scatter 21%. Slightly worse for the Mustang; the Crown Victoria still misses. |

So no single setting fixes it. The likely way forward is hardening steel plus a soft nose, with each car's front fitted to its own test. That would change every crash in the app and its games, and the limits at which parts come off would need setting again.

## What it means when you use the simulator

- **Fine for:** comparing settings (speed, stiffness, mass, belts and airbags), and seeing how crush, stopping time and deceleration hang together.
- **Not for:** a real car's peak deceleration, or what happens at a given millisecond.
- **Injury numbers inherit the pulse's faults.** The dummy is driven by this pulse. How much that shifts its readings hasn't been measured.
- **Only this crash was compared:** full width, rigid barrier, 56 km/h. Nothing here says how good the other speeds, barriers, labs or cars are.

## Method

**The same measurement on both sides.**

- **Tests.** The mean of the left and right accelerometers at the rear of the passenger compartment (rear sills or rear-seat crossmember), as recorded, less their mean before contact.
- **Model.** The mean motion of the cabin's nodes, from first contact.
- **Both** are filtered to channel class CFC 60 with the same code. Speed and travel are integrated from the deceleration, starting at the impact speed. Crush is the cabin's travel until it stops, the usual way to get it from an accelerometer. The app's own crush figure (how far the front face moves toward the cabin) is a little larger, 583 mm for the Lexus.

**The shape numbers** cover the first 150 ms. Magnitude and phase are Sprague and Geers' metrics: is the curve too strong or too weak overall, and does it rise and fall at the right times? Scatter is the standard deviation of the difference between the curves.

**The tolerance is how much real tests differ.** This follows accepted practice for crash models in roadside safety, where pass or fail limits are "determined based on variation between repeated tests" \[[1](#sources)\]. Three pairs of sister tests, the same car tested in two model years, give the spread:

| Pair | Crush | Peak | Average | Time to zero | Rebound | Magnitude | Phase | Scatter |
|---|---|---|---|---|---|---|---|---|
| Lexus RX 350, 2010 and 2013 | 0.9% | 4.2% | 1.4% | 0.9% | 1.0 km/h | 2.3% | 3.6% | 4.6% |
| Ford Mustang, 2010 and 2012 | 4.9% | 3.4% | 5.8% | 5.5% | 0.6 km/h | 4.0% | 10.6% | 16.1% |
| Toyota Yaris, 2007 and 2008 | 8.6% | 15.1% | 0.1% | 0.3% | 0.6 km/h | 7.5% | 11.0% | 16.2% |

- **For values,** the tolerance is the difference that two tests of one car stay within 95% of the time: 3.18 (Student's t for three pairs) times the pairs' root mean square.
- **For phase and scatter,** which have no sign, it is the most different pair.
- **The rule was fixed before the model was run,** and the script works the numbers out from the data.
- **It is a generous yardstick.** Three pairs are few, and the pairs aren't true repeats: engines and body styles differ (the Yaris pair is a sedan and a hatchback).

**Known misses are held.** The check stores the size of each miss. It fails if one changes by more than 0.5 points or a new one appears, so a change to the solver shows up here.

**Cars that don't quite match.**

- **Mustang.** The model is a GT500; the test car was a 2015 V6. The tests of the older 2010 and 2012 cars differ from the 2015 one by 12–15% in phase and 18–24% in scatter.
- **Crown Victoria.** The model is a Police Interceptor; the test car was a 2001 civilian sedan. Whether their front structures are the same wasn't checked.

## Sources

Every test number comes from the record and the sensor recordings in NHTSA's vehicle crash test database, read on 22 December 2026. `tools/validation/tests.json` holds them with each channel's address; `tools/validation/fetch-tests.js` rebuilds it. The PDF reports are linked for reference; no number was taken from them.

| Test | Car | Date | Mass | Speed | Channels | Links |
|---|---|---|---|---|---|---|
| 3614 | 2001 Ford Crown Victoria | 2001-01-23 | 2,013 kg | 56.27 km/h | 89, 90 | [record](https://nrd.api.nhtsa.dot.gov/nhtsa/vehicle/api/v1/vehicle-database-test-results/metadata/3614), [report](https://nrd-static.nhtsa.dot.gov/reports/vehdb/v00000/v03600/v03614R001.pdf) |
| 5677 | 2007 Toyota Yaris | 2006-05-16 | 1,271 kg | 56.3 km/h | 89, 91 | [record](https://nrd.api.nhtsa.dot.gov/nhtsa/vehicle/api/v1/vehicle-database-test-results/metadata/5677), [report](https://nrd-static.nhtsa.dot.gov/reports/vehdb/v00000/v05600/v05677R001.pdf) |
| 6221 | 2008 Toyota Yaris | 2007-10-10 | 1,245 kg | 56.2 km/h | 119, 121 | [record](https://nrd.api.nhtsa.dot.gov/nhtsa/vehicle/api/v1/vehicle-database-test-results/metadata/6221), [report](https://nrd-static.nhtsa.dot.gov/reports/vehdb/v00000/v06200/v06221R001.pdf) |
| 6643 | 2010 Lexus RX 350 | 2009-04-22 | 2,163 kg | 56.34 km/h | 89, 90 | [record](https://nrd.api.nhtsa.dot.gov/nhtsa/vehicle/api/v1/vehicle-database-test-results/metadata/6643), [report](https://nrd-static.nhtsa.dot.gov/reports/vehdb/v00000/v06600/v06643R004.pdf) |
| 6646 | 2010 Ford Mustang | 2009-04-27 | 1,766 kg | 56.2 km/h | 87, 89 | [record](https://nrd.api.nhtsa.dot.gov/nhtsa/vehicle/api/v1/vehicle-database-test-results/metadata/6646), [report](https://nrd-static.nhtsa.dot.gov/reports/vehdb/v00000/v06600/v06646R001.pdf) |
| 7475 | 2012 Ford Mustang | 2011-10-12 | 1,776 kg | 56.4 km/h | 93, 94 | [record](https://nrd.api.nhtsa.dot.gov/nhtsa/vehicle/api/v1/vehicle-database-test-results/metadata/7475), [report](https://nrd-static.nhtsa.dot.gov/reports/vehdb/v00000/v07400/v07475R001.pdf) |
| 7873 | 2013 Lexus RX 350 | 2012-06-12 | 2,189 kg | 56.08 km/h | 93, 94 | [record](https://nrd.api.nhtsa.dot.gov/nhtsa/vehicle/api/v1/vehicle-database-test-results/metadata/7873), [report](https://nrd-static.nhtsa.dot.gov/reports/vehdb/v00000/v07800/v07873R001.pdf) |
| 9059 | 2015 Ford Mustang | 2015-01-06 | 1,764 kg | 55.99 km/h | 93, 94 | [record](https://nrd.api.nhtsa.dot.gov/nhtsa/vehicle/api/v1/vehicle-database-test-results/metadata/9059), [report](https://nrd-static.nhtsa.dot.gov/reports/vehdb/v00000/v09000/v09059R001.pdf) |

**Damaged copies.** For tests 3614, 5677 and 6221 the site's text files of these channels are cut short, and two channel numbers return the same file. The binary (UDS) files are intact: their largest and smallest values match the database's. For the other five tests, both kinds of file give the same pulse to within rounding.

1. D. Marzougui, *Application of Finite Element Analysis (FEA) in Roadside Hardware Safety*, 2016, slide 14, on the procedure of NCHRP Web-Only Document 179: [faa.niar.wichita.edu](https://faa.niar.wichita.edu/Portals/0/FE_RoadSide_V3.pdf). The NCHRP document itself couldn't be opened, so its own numeric limits aren't used here.
