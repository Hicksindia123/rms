-- DEC-107: names in the user's mapping sheet that differ from the RMS product names, as agreed with
-- the user on 2026-12-29. AM-08 and DMT-423 exist twice in RMS: these are the entries the gate uses.
insert into public.system_settings (key, value, category, description, source_ref) values
  ('marketplace.sheet_names',
   '{
      "HOT WATER BOTTLE BOTH SIDE RIBBED": "ITM-00026",
      "HOT WATER BOTTLE ONE SIDE RIBBED": "ITM-00238",
      "HOT WATER BOTTLE ONE SIDE RIBBED WITH COVER": "ITM-00028",
      "DMT 401R DIGITAL THERMOMETER": "ITM-00165",
      "AM-08 ANTI DECUBITUS MATTRESS": "ITM-00200",
      "DMT-423 DIGITAL THERMOMETER (FLEXIBLE)": "ITM-00197"
    }'::jsonb, 'accounts',
   'Mapping sheet: product name in the sheet -> RMS item code, where the names differ or RMS has the product twice.',
   'DEC-107')
on conflict (key) do nothing;
