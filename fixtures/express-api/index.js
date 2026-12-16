const express = require("express");
const users = require("./routes/users");
const app = express();
app.get("/health", (req, res) => res.send("ok"));
app.use("/api/users", users);
app.listen(process.env.PORT || 3000);
