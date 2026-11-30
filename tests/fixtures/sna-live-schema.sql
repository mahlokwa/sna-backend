-- SNA Driving School schema-only fixture for an isolated test database.
-- Source: SHOW CREATE TABLE from Railway MySQL-tSRY, database railway, MySQL 9.7.4.
-- Table definitions are ordered by foreign-key dependencies.
-- Missing-table results from the live audit:
-- ERROR 1146 (42S02): Table 'railway.auth_sessions' doesn't exist
-- ERROR 1146 (42S02): Table 'railway.auth_rate_limits' doesn't exist
-- ERROR 1146 (42S02): Table 'railway.recovery_email_jobs' doesn't exist
-- ERROR 1146 (42S02): Table 'railway.instructor_slot_availability' doesn't exist

CREATE TABLE `staff` (
  `staffId` int NOT NULL AUTO_INCREMENT,
  `fullName` varchar(100) NOT NULL,
  `role` varchar(50) DEFAULT NULL,
  `email` varchar(100) DEFAULT NULL,
  `phoneNumber` varchar(20) DEFAULT NULL,
  `username` varchar(50) NOT NULL,
  `passwordHash` varchar(255) NOT NULL,
  `createdAt` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `is_active` tinyint(1) DEFAULT '1',
  PRIMARY KEY (`staffId`),
  UNIQUE KEY `username` (`username`),
  UNIQUE KEY `email` (`email`)
) ENGINE=InnoDB AUTO_INCREMENT=10 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `customers` (
  `customerId` int NOT NULL AUTO_INCREMENT,
  `fullName` varchar(100) NOT NULL,
  `phoneNumber` varchar(20) NOT NULL,
  `email` varchar(100) DEFAULT NULL,
  `address` text,
  `createdAt` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `package_type` varchar(255) DEFAULT NULL,
  `packagePrice` decimal(10,2) DEFAULT '3000.00',
  `drivingLessonsPrice` decimal(10,2) DEFAULT '3000.00',
  `learnersFee` decimal(10,2) DEFAULT '0.00',
  `totalLessons` int DEFAULT '15',
  `pricePerLesson` decimal(10,2) DEFAULT '200.00',
  `lessonsUsed` int DEFAULT '0',
  `emergency_contact_name` varchar(100) DEFAULT NULL,
  `emergency_contact_phone` varchar(20) DEFAULT NULL,
  `booking_token` varchar(64) DEFAULT NULL,
  `archived` tinyint(1) DEFAULT '0',
  PRIMARY KEY (`customerId`),
  UNIQUE KEY `booking_token` (`booking_token`)
) ENGINE=InnoDB AUTO_INCREMENT=504 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `trucks` (
  `id` int NOT NULL AUTO_INCREMENT,
  `number_plate` varchar(20) NOT NULL,
  `is_active` tinyint(1) DEFAULT '1',
  `instructor_id` int DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `number_plate` (`number_plate`),
  KEY `fk_trucks_instructor` (`instructor_id`),
  CONSTRAINT `fk_trucks_instructor` FOREIGN KEY (`instructor_id`) REFERENCES `staff` (`staffId`) ON DELETE SET NULL
) ENGINE=InnoDB AUTO_INCREMENT=4 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `bookings` (
  `bookingId` int NOT NULL AUTO_INCREMENT,
  `customerId` int NOT NULL,
  `lessonDate` date NOT NULL,
  `startTime` time NOT NULL,
  `endTime` time NOT NULL,
  `status` enum('booked','confirmed','completed','cancelled') NOT NULL,
  `instructorId` int DEFAULT NULL,
  `createdAt` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `truck_id` int DEFAULT NULL,
  PRIMARY KEY (`bookingId`),
  UNIQUE KEY `unique_truck_slot` (`truck_id`,`startTime`,`lessonDate`),
  KEY `customerId` (`customerId`),
  KEY `instructorId` (`instructorId`),
  CONSTRAINT `bookings_ibfk_1` FOREIGN KEY (`customerId`) REFERENCES `customers` (`customerId`),
  CONSTRAINT `bookings_ibfk_2` FOREIGN KEY (`instructorId`) REFERENCES `staff` (`staffId`) ON DELETE SET NULL,
  CONSTRAINT `fk_truck` FOREIGN KEY (`truck_id`) REFERENCES `trucks` (`id`)
) ENGINE=InnoDB AUTO_INCREMENT=34971 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `payments` (
  `paymentId` int NOT NULL AUTO_INCREMENT,
  `customerId` int NOT NULL,
  `packageDescription` varchar(255) DEFAULT NULL,
  `amountPaid` decimal(10,2) NOT NULL,
  `amountTowardLessons` decimal(10,2) DEFAULT '0.00',
  `amountTowardLearners` decimal(10,2) DEFAULT '0.00',
  `amountOwing` decimal(10,2) DEFAULT NULL,
  `paymentDate` date NOT NULL,
  `notes` text,
  `recordedBy` varchar(100) DEFAULT NULL,
  PRIMARY KEY (`paymentId`),
  KEY `customerId` (`customerId`),
  CONSTRAINT `payments_ibfk_1` FOREIGN KEY (`customerId`) REFERENCES `customers` (`customerId`)
) ENGINE=InnoDB AUTO_INCREMENT=631 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
