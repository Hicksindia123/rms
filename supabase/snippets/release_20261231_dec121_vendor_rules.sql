-- DEC-121: vendor eligibility for a catalogue that is loaded after the migrations. Safe to run again.
select rms_private.apply_vendor_rules_dec121();
