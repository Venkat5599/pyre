pragma circom 2.1.6;

// Test circuit for "Start a ceremony": prove you know a birth year that makes
// you at least 18 in `year`, without revealing it. Small on purpose.
template Num2Bits(n) {
    signal input in;
    signal output out[n];
    var acc = 0;
    var e = 1;
    for (var i = 0; i < n; i++) {
        out[i] <-- (in >> i) & 1;
        out[i] * (out[i] - 1) === 0;
        acc += out[i] * e;
        e = e + e;
    }
    acc === in;
}

template Over18() {
    signal input year;      // public: the current year
    signal input birth;     // private
    signal output ok;
    // age - 18 must fit in 8 bits, so age is between 18 and 273
    component bits = Num2Bits(8);
    bits.in <== year - birth - 18;
    ok <== 1;
}

component main { public [year] } = Over18();
