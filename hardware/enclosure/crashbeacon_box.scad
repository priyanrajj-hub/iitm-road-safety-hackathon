// CrashBeacon Optional Black-Box Node — Parametric PETG/ABS Enclosure
// Units: mm  |  Print in PETG (higher heat resistance on Indian car dashboards)

$fn = 36;
inner_w = 96;
inner_d = 66;
inner_h = 34;
wall = 2.8;
corner_r = 4;

module rounded_box(w, d, h, r) {
    hull() {
        for (x = [r, w - r])
            for (y = [r, d - r])
                translate([x, y, 0]) cylinder(r = r, h = h);
    }
}

module base_shell() {
    difference() {
        union() {
            rounded_box(inner_w + 2*wall, inner_d + 2*wall, inner_h + wall, corner_r);
            // Side VHB / screw mounting tabs
            for (sx = [-10, inner_w + 2*wall]) {
                translate([sx, inner_d/2 + wall - 10, 0])
                    cube([10, 20, 4]);
            }
        }
        // Hollow cavity
        translate([wall, wall, wall])
            rounded_box(inner_w, inner_d, inner_h + 2, 2);

        // USB-C charging & 12V harness cutout (left wall)
        translate([-1, 18, wall + 6])
            cube([wall + 3, 14, 9]);

        // GPS SMA / antenna exit (right wall)
        translate([inner_w + wall - 1, 20, wall + 12])
            rotate([0, 90, 0]) cylinder(r = 3.6, h = wall + 3);

        // Mounting screw holes
        translate([-5, inner_d/2 + wall, -1]) cylinder(r = 2.1, h = 6);
        translate([inner_w + 2*wall + 5, inner_d/2 + wall, -1]) cylinder(r = 2.1, h = 6);
    }

    // M2.5 PCB standoffs
    for (px = [wall + 8, wall + inner_w - 8])
        for (py = [wall + 8, wall + inner_d - 8])
            translate([px, py, wall])
                difference() {
                    cylinder(r = 3.2, h = 5);
                    cylinder(r = 1.1, h = 6);
                }
}

module lid() {
    translate([0, inner_d + 2*wall + 14, 0])
    difference() {
        rounded_box(inner_w + 2*wall, inner_d + 2*wall, wall + 2.5, corner_r);
        // 3 illuminated tactile button cutouts: CANCEL, FIRE, TRAPPED
        for (i = [0, 1, 2])
            translate([wall + 20 + i*28, wall + 33, -1])
                cylinder(r = 6.2, h = wall + 5);
        // Buzzer acoustic vent slots
        for (s = [0, 1, 2])
            translate([wall + 12 + s*5, wall + 10, -1])
                cube([2.2, 12, wall + 5]);
        // MQ-2 smoke intake grille (top-right)
        for (gx = [0, 1, 2])
            for (gy = [0, 1, 2])
                translate([wall + 66 + gx*6, wall + 10 + gy*5, -1])
                    cylinder(r = 1.6, h = wall + 5);
    }
}

base_shell();
lid();
