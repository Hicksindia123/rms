-- DEC-83 fix-forward: qr_dispatch_cartons (which carton went in which dispatch, and its
-- cancellation) is a business table and is audited like every other one (G-17). The bulk code
-- tables qr_cartons / qr_units stay unaudited by design (their qr_batches row is audited and they
-- are immutable); OTPs and verified sessions hold hashes only and are short-lived.
select rms_private.attach_standard_triggers('public.qr_dispatch_cartons');
