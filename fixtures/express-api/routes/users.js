const express = require("express");
const Stripe = require("stripe");
const router = express.Router();
router.get("/", list);
router.post("/:id/charge", async (req, res) => { res.json({}); });
function list(req, res) { res.json([]); }
module.exports = router;
