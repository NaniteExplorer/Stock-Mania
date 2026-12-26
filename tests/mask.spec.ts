import { maskIdentifier } from "@/core/mask";
import { check, done, section } from "./harness";

section("maskIdentifier keeps only the tail");
check("policy number keeps last 4", maskIdentifier("POL123456781234"), "•••• 1234");
check("spaces are stripped", maskIdentifier("KA 05 MN 7788"), "•••• 7788");
check("custom visible count", maskIdentifier("ABCDEFGH", 6), "•••• CDEFGH");
check("exactly visible length shows last 2", maskIdentifier("1234"), "•••• 34");
check("short value shows last 2", maskIdentifier("XYZ"), "•••• YZ");
check("two chars fully masked", maskIdentifier("AB"), "••••");
check("empty stays empty", maskIdentifier("   "), "");
done();
