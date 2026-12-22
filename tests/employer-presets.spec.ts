/** Employer presets and the Combobox model (earnings-hub.md D-EH5). */
import { EMPLOYER_PRESETS, employerShortLabel, findEmployerPreset, logoUrl, monogram, presetKeywords, ROLE_PRESETS, LOCATION_PRESETS } from "@/ui/employers/presets";
import { filterOptions, freeTextOffer, moveActive } from "../components/ui/combobox-model";
import { check, checkTrue, done, section } from "./harness";

section("presets");
checkTrue("about 40 presets", EMPLOYER_PRESETS.length >= 40);
check("names are unique", new Set(EMPLOYER_PRESETS.map((p) => p.name.toLowerCase())).size, EMPLOYER_PRESETS.length);
checkTrue("every domain is usable", EMPLOYER_PRESETS.every((p) => logoUrl(p.domain) !== null));
check("Eva preset", JSON.stringify(findEmployerPreset("evolutionalgorithms")), JSON.stringify({ name: "EvolutionAlgorithms", shortName: "Eva", domain: "evawinoptimize.com" }));
check("short name resolves", findEmployerPreset("Eva")?.name, "EvolutionAlgorithms");
check("short label in tight spaces", employerShortLabel("EvolutionAlgorithms"), "Eva");
check("alias resolves", findEmployerPreset("Tata Consultancy Services")?.name, "TCS");
check("unknown name → null", findEmployerPreset("Acme Widgets"), null);
check("unknown keeps its name as label", employerShortLabel("Acme Widgets"), "Acme Widgets");
check("favicon URL only from Google's service", logoUrl("google.com"), "https://www.google.com/s2/favicons?domain=google.com&sz=64");
check("no domain → monogram", logoUrl(""), null);
check("monogram two words", monogram("Goldman Sachs"), "GS");
check("monogram one word", monogram("acme"), "A");
checkTrue("Remote is a location", LOCATION_PRESETS.includes("Remote"));
checkTrue("SDE II is a role", ROLE_PRESETS.includes("SDE II"));

section("combobox model");
const opts = EMPLOYER_PRESETS.map((p) => ({ value: p.name, label: p.name, keywords: presetKeywords(p) }));
check("typing Eva finds EvolutionAlgorithms", filterOptions(opts, "Eva")[0]?.label, "EvolutionAlgorithms");
check("prefix ranks first", filterOptions(opts, "goo")[0]?.label, "Google");
check("empty query lists all (capped)", filterOptions(opts, "").length, Math.min(50, opts.length));
check("free text offered when nothing matches exactly", freeTextOffer(opts, "Acme", true), "Acme");
check("no free text on an exact match", freeTextOffer(opts, "google", true), null);
check("no free text when disallowed", freeTextOffer(opts, "Acme", false), null);
check("down from none → first", moveActive(-1, "down", 3), 0);
check("up from none → last", moveActive(-1, "up", 3), 2);
check("wraps", moveActive(2, "down", 3), 0);
check("empty list → none", moveActive(0, "down", 0), -1);
done();
